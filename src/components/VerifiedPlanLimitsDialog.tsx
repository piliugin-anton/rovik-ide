import { createResource, createSignal, createUniqueId, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ConfirmDialog } from './ConfirmDialog';
import { formatHarnessRate, parseHarnessRate } from '../lib/harnessRates';
import { updateProjectSettings, type VerifiedPlanLimits } from '../lib/projectProfile';

import { VERIFIED_PLAN_LIMITS } from '../lib/generated/preparation';

const { defaults, minContextKiB, maxContextKiB } = VERIFIED_PLAN_LIMITS;

/** Sets the trusted worker limits for future verified plans in this project. */
export default function VerifiedPlanLimitsDialog(props: { root: string; onClose: () => void }) {
  const id = createUniqueId();
  const [context, setContext] = createSignal('');
  const [spending, setSpending] = createSignal('');
  const [error, setError] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [loaded, { refetch }] = createResource(
    () => props.root,
    async (root) => {
      const saved = await invoke<{ verifiedPlanLimits?: VerifiedPlanLimits } | null>(
        'load_project_settings',
        { root }
      );
      const value = saved?.verifiedPlanLimits === undefined ? defaults : saved.verifiedPlanLimits;
      setContext(typeof value?.contextBytes === 'number' ? String(value.contextBytes / 1024) : '');
      setSpending(formatHarnessRate(value?.costMicrounits));
      return true;
    }
  );
  const limits = (): VerifiedPlanLimits | undefined => {
    const kib = Number(context());
    const costMicrounits = parseHarnessRate(spending());
    if (
      !Number.isInteger(kib) ||
      kib < minContextKiB ||
      kib > maxContextKiB ||
      costMicrounits === undefined
    )
      return;
    return { contextBytes: kib * 1024, costMicrounits };
  };
  async function save() {
    const value = limits();
    if (!value || saving() || loaded.error || !loaded()) return;
    setSaving(true);
    setError('');
    try {
      await updateProjectSettings(props.root, {
        verifiedPlanLimits:
          value.contextBytes === defaults.contextBytes &&
          value.costMicrounits === defaults.costMicrounits
            ? undefined
            : value,
      });
      props.onClose();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <ConfirmDialog
      title="Verified plan limits"
      message="These limits apply to new verified runs in this project. Preparation chat calls are billed separately."
      confirmLabel="Save"
      confirmDisabled={!!loaded.error || !loaded() || !limits() || saving()}
      onCancel={() => {
        if (!saving()) props.onClose();
      }}
      onConfirm={() => void save()}
    >
      <Show
        when={!loaded.error}
        fallback={
          <div class="new-project-note error" role="alert">
            Couldn’t load limits. {String(loaded.error)}{' '}
            <button class="link-button" onClick={() => void refetch()}>
              Retry
            </button>
          </div>
        }
      >
        <label class="new-project-label" for={id + '-context'}>
          Context per request (KiB)
        </label>
        <input
          class="new-project-input"
          id={id + '-context'}
          type="number"
          min={minContextKiB}
          max={maxContextKiB}
          step="1"
          value={context()}
          disabled={!loaded() || saving()}
          onInput={(e) => setContext(e.currentTarget.value)}
        />
        <label class="new-project-label" for={id + '-spending'}>
          Implementation spending limit (provider currency)
        </label>
        <input
          class="new-project-input"
          id={id + '-spending'}
          type="text"
          inputmode="decimal"
          value={spending()}
          disabled={!loaded() || saving()}
          onInput={(e) => setSpending(e.currentTarget.value)}
        />
        <Show when={loaded() && !limits()}>
          <div class="new-project-note error" role="alert">
            Enter {minContextKiB}–{maxContextKiB} whole KiB and a nonnegative amount with up to six
            decimal places.
          </div>
        </Show>
        <Show when={error()}>
          <div class="new-project-note error" role="alert">
            {error()}
          </div>
        </Show>
      </Show>
    </ConfirmDialog>
  );
}
