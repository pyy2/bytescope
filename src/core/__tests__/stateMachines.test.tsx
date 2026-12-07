import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { HexViewport } from '../../components/HexViewport';
import { format as ggufFormat } from '../../formats/gguf';

beforeAll(() => {
  if (typeof URL.createObjectURL !== 'function') {
    URL.createObjectURL = () => 'blob:mock';
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    URL.revokeObjectURL = () => {};
  }
});

afterEach(() => {
  cleanup();
});

function createDeferredFile(name: string) {
  let resolveBuf!: (buf: ArrayBuffer) => void;
  let rejectBuf!: (err: Error) => void;
  const promise = new Promise<ArrayBuffer>((res, rej) => {
    resolveBuf = res;
    rejectBuf = rej;
  });
  const file = new File([new Uint8Array([0x50, 0x4b])], name, { type: 'application/octet-stream' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: () => promise,
  });
  return { file, resolveBuf, rejectBuf };
}

describe('ISS-1 (SM-1 & SM-6): Async file load race, error handling, retry, format lock & lens reset', () => {
  it('discards stale async loadUserFile resolution when a newer sample is loaded first', async () => {
    render(<App />);
    const input = document.getElementById('file-upload') as HTMLInputElement;
    const slow = createDeferredFile('slow-stale.bin');

    fireEvent.change(input, { target: { files: [slow.file] } });
    expect(screen.getByText('Loading file…')).toBeTruthy();

    // Switch to a built-in sample while slow file is still reading
    const wasmTab = screen.getByRole('tab', { name: 'mad.wasm' });
    fireEvent.click(wasmTab);
    expect(screen.getByText('mad.wasm', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByText('Loading file…')).toBeNull();

    // Now resolve the stale slow file — it MUST NOT overwrite mad.wasm
    await act(async () => {
      slow.resolveBuf(new Uint8Array([0x01, 0x02, 0x03, 0x04]).buffer);
      await Promise.resolve();
    });

    expect(screen.getByText('mad.wasm', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByText('slow-stale.bin')).toBeNull();
  });

  it('transitions to dismissible alert on rejected file.arrayBuffer() and clears input.value for same-file retry', async () => {
    render(<App />);
    const input = document.getElementById('file-upload') as HTMLInputElement;
    const bad = createDeferredFile('unreadable.bin');

    fireEvent.change(input, { target: { files: [bad.file] } });
    expect(input.value).toBe('');

    await act(async () => {
      bad.rejectBuf(new Error('Disk read failed'));
      await Promise.resolve();
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Disk read failed');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('locks initial detected format on user file upload so patching magic bytes stays in the format lens', async () => {
    render(<App />);
    const input = document.getElementById('file-upload') as HTMLInputElement;
    const ggufBytes = ggufFormat.samples[0].build();
    const userGguf = new File([new Uint8Array(ggufBytes)], 'custom-model.gguf');
    Object.defineProperty(userGguf, 'arrayBuffer', {
      value: () => Promise.resolve(new Uint8Array(ggufBytes).buffer),
    });

    await act(async () => {
      fireEvent.change(input, { target: { files: [userGguf] } });
      await Promise.resolve();
    });

    expect(screen.getByText('custom-model.gguf')).toBeTruthy();
    expect(screen.getByText('GGUF LLM Weights')).toBeTruthy();

    // Click byte 0x0000 and patch it from 47 ('G') to FF — must remain in GGUF lens, not drop to Raw Binary
    const firstByte = screen.getByRole('button', { name: /Offset 0x0000/i });
    fireEvent.click(firstByte);
    const patchInput = screen.getByLabelText(/Patch 0x0000/i) as HTMLInputElement;
    fireEvent.change(patchInput, { target: { value: 'FF' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(screen.getByText('GGUF LLM Weights')).toBeTruthy();
    expect(screen.getByText('1 patched')).toBeTruthy();
  });
});

describe('ISS-2 (SM-3): Hover isolation, coherent effectiveRegionId & clamped diagnostic jumps', () => {
  it('does not clobber selected region when hovering over bytes of another region and clears hover on mouseleave', () => {
    const onSelect = vi.fn();
    const bytes = new Uint8Array(32);
    const regions = [
      { id: 'r1', name: 'Header', start: 0, end: 15, colorIndex: 1 as const, category: 'header' as const, summary: 'hdr' },
      { id: 'r2', name: 'Body', start: 16, end: 31, colorIndex: 2 as const, category: 'payload' as const, summary: 'body' },
    ];

    render(
      <HexViewport
        bytes={bytes}
        regions={regions}
        selection={{ regionId: 'r2', activeBytes: [16], hoverByte: null }}
        onSelect={onSelect}
      />,
    );

    const headerByte = screen.getByRole('button', { name: /Offset 0x0000/i });
    fireEvent.mouseEnter(headerByte);
    expect(onSelect).toHaveBeenLastCalledWith({ hoverByte: 0 });
    expect(onSelect.mock.calls.at(-1)?.[0]).not.toHaveProperty('regionId');

    const scroller = headerByte.closest('.overflow-auto')!;
    fireEvent.mouseLeave(scroller);
    expect(onSelect).toHaveBeenLastCalledWith({ hoverByte: null });
  });
});

describe('ISS-3 (SM-2): Drag-and-drop overlay ignores text drags and stays stable across child boundaries', () => {
  it('ignores non-file drags and does not flicker on internal child dragleave', () => {
    const { container } = render(<App />);
    const root = container.firstElementChild as HTMLElement;
    const header = container.querySelector('header') as HTMLElement;

    // Text drag must NOT show drop overlay
    fireEvent.dragOver(root, { dataTransfer: { types: ['text/plain'], files: [] } });
    expect(screen.queryByText(/Drop any binary file here/i)).toBeNull();

    // File drag enters DRAGGING
    fireEvent.dragEnter(root, { dataTransfer: { types: ['Files'], files: [] } });
    expect(screen.getByText(/Drop any binary file here/i)).toBeTruthy();

    // dragleave into internal child keeps DRAGGING
    const childLeave = new MouseEvent('dragleave', { bubbles: true, relatedTarget: header });
    fireEvent(root, childLeave);
    expect(screen.getByText(/Drop any binary file here/i)).toBeTruthy();

    // dragleave outside root returns to IDLE
    const outsideLeave = new MouseEvent('dragleave', { bubbles: true, relatedTarget: null });
    fireEvent(root, outsideLeave);
    expect(screen.queryByText(/Drop any binary file here/i)).toBeNull();
  });
});

describe('ISS-4 (SM-4 & SM-5): Roving tabindex reachability and virtual hex scroll clamping', () => {
  it('keeps exactly one tab focusable (tabIndex=0) when AI filter hides the currently loaded sample and supports ArrowRight', () => {
    render(<App />);
    // Toggle AI / HF Models filter while initial non-AI sample (7z) is active
    const aiToggle = screen.getByRole('button', { name: 'AI / HF Models' });
    fireEvent.click(aiToggle);

    const tabs = screen.getAllByRole('tab');
    expect(tabs.length).toBeGreaterThan(0);
    const focusableTabs = tabs.filter((t) => t.tabIndex === 0);
    expect(focusableTabs.length).toBe(1);
    expect(focusableTabs[0]).toBe(tabs[0]);

    // Keyboard ArrowRight from first tab loads and selects the second visible tab
    tabs[0].focus();
    fireEvent.keyDown(tabs[0].parentElement!, { key: 'ArrowRight' });
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(tabs[1].tabIndex).toBe(0);
  });

  it('clamps virtual scrollTop when switching from a large buffer to a tiny buffer so hex rows never go blank', () => {
    const large = new Uint8Array(4096);
    const small = new Uint8Array(32);
    const { rerender } = render(
      <HexViewport
        bytes={large}
        regions={[]}
        selection={{ regionId: null, activeBytes: [], hoverByte: null }}
        onSelect={() => {}}
        resetKey={1}
      />,
    );

    const scroller = document.querySelector('.overflow-auto') as HTMLElement;
    fireEvent.scroll(scroller, { target: { scrollTop: 5000 } });

    rerender(
      <HexViewport
        bytes={small}
        regions={[]}
        selection={{ regionId: null, activeBytes: [], hoverByte: null }}
        onSelect={() => {}}
        resetKey={2}
      />,
    );

    expect(screen.getByRole('button', { name: /Offset 0x0000/i })).toBeTruthy();
  });
});
