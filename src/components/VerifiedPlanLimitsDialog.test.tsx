import { container } from '../test/dom';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'solid-js/web';
import { flush } from '../test/chatPanel';
import PlanImplementationAction from './PlanImplementationAction';

test('the plan action saves exact limits per project, preserves zero and leaves an existing run alone', async () => {
  const settings = new Map<string, any>([['/one', { memory: false }]]);
  let loadFailed = false;
  (window as any).__TAURI_INTERNALS__ = {
    invoke: async (command: string, args: any) => {
      if (command === 'load_project_settings') {
        if (loadFailed) throw new Error('Settings unavailable');
        return settings.get(args.root) ?? null;
      }
      if (command === 'save_project_settings') settings.set(args.root, args.settings);
      return null;
    },
  };
  const root = container();
  const dispose = render(
    () => (
      <PlanImplementationAction
        path=".rovik/plans/test.md"
        root="/one"
        content="# Test"
        canImplement
        onImplement={() => assert.fail('saving must not start a run')}
      />
    ),
    root
  );
  const open = async () => {
    [...root.querySelectorAll('button')].find((b) => b.textContent === 'Limits')!.click();
    await flush();
    return document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  };
  const field = (dialog: HTMLElement, type: string) =>
    dialog.querySelector<HTMLInputElement>('input[type="' + type + '"]')!;
  const edit = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  try {
    await flush();
    let dialog = await open();
    assert.equal(field(dialog, 'number').value, '64');
    assert.equal(field(dialog, 'text').value, '10');
    edit(field(dialog, 'number'), '4');
    assert.equal(dialog.querySelector<HTMLButtonElement>('.primary')!.disabled, true);
    edit(field(dialog, 'number'), String(Number(field(dialog, 'number').max) + 1));
    assert.equal(dialog.querySelector<HTMLButtonElement>('.primary')!.disabled, true);
    edit(field(dialog, 'number'), '128');
    edit(field(dialog, 'text'), '0.0000001');
    assert.equal(dialog.querySelector<HTMLButtonElement>('.primary')!.disabled, true);
    edit(field(dialog, 'text'), '2.500001');
    dialog.querySelector<HTMLButtonElement>('.primary')!.click();
    await flush();
    assert.deepEqual(settings.get('/one'), {
      memory: false,
      verifiedPlanLimits: { contextBytes: 131072, costMicrounits: 2500001 },
    });
    dialog = await open();
    assert.equal(field(dialog, 'number').value, '128');
    assert.equal(field(dialog, 'text').value, '2.500001');
    edit(field(dialog, 'text'), '0');
    dialog.querySelector<HTMLButtonElement>('.primary')!.click();
    await flush();
    assert.equal(settings.get('/one').verifiedPlanLimits.costMicrounits, 0);
    loadFailed = true;
    dialog = await open();
    assert.match(dialog.textContent!, /Settings unavailable/);
    assert.equal(dialog.querySelector<HTMLButtonElement>('.primary')!.disabled, true);
    loadFailed = false;
    dialog.querySelector<HTMLButtonElement>('.link-button')!.click();
    await flush();
    assert.equal(field(dialog, 'text').value, '0');
    edit(field(dialog, 'number'), '64');
    edit(field(dialog, 'text'), '10');
    dialog.querySelector<HTMLButtonElement>('.primary')!.click();
    await flush();
    assert.deepEqual(settings.get('/one'), { memory: false });
  } finally {
    dispose();
  }
});
