import { describe, expect, it, vi } from 'vitest';

import {
  GRAPHIFY_PICK_DIALOG_CHANNEL,
  registerGraphifyDialogHandlers,
} from '../../src/main/ipc';

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

function createHarness(picker: { pickGraphifyJsonFile: () => Promise<string | undefined> }) {
  const handlers = new Map<string, InvokeHandler>();
  const dispose = registerGraphifyDialogHandlers(
    {
      handle: (channel, handler) => { handlers.set(channel, handler); },
      removeHandler: (channel) => { handlers.delete(channel); },
    },
    picker,
  );
  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`missing handler: ${channel}`);
    return Promise.resolve().then(() => handler(Object.freeze({}), ...args));
  };
  return { dispose, handlers, invoke };
}

describe('dialog:pick-graphify-json IPC', () => {
  it('registers only the dialog channel and unregisters it on dispose', () => {
    const harness = createHarness({ pickGraphifyJsonFile: vi.fn(async () => undefined) });
    expect([...harness.handlers.keys()]).toEqual([GRAPHIFY_PICK_DIALOG_CHANNEL]);
    harness.dispose();
    expect(harness.handlers.size).toBe(0);
    harness.dispose(); // idempotent
  });

  it('routes a picked absolute path through to the renderer', async () => {
    const picker = { pickGraphifyJsonFile: vi.fn(async () => 'C:\\graphs\\graph.json') };
    const harness = createHarness(picker);
    await expect(harness.invoke(GRAPHIFY_PICK_DIALOG_CHANNEL)).resolves.toBe('C:\\graphs\\graph.json');
    expect(picker.pickGraphifyJsonFile).toHaveBeenCalledTimes(1);
  });

  it('resolves undefined when the user cancels the dialog', async () => {
    const harness = createHarness({ pickGraphifyJsonFile: vi.fn(async () => undefined) });
    await expect(harness.invoke(GRAPHIFY_PICK_DIALOG_CHANNEL)).resolves.toBeUndefined();
  });

  it('rejects any arguments before touching the picker', async () => {
    const picker = { pickGraphifyJsonFile: vi.fn(async () => undefined) };
    const harness = createHarness(picker);
    await expect(harness.invoke(GRAPHIFY_PICK_DIALOG_CHANNEL, 'C:\\graphs\\graph.json'))
      .rejects.toThrow(/does not accept arguments/u);
    await expect(harness.invoke(GRAPHIFY_PICK_DIALOG_CHANNEL, null))
      .rejects.toThrow(/does not accept arguments/u);
    expect(picker.pickGraphifyJsonFile).not.toHaveBeenCalled();
  });
});
