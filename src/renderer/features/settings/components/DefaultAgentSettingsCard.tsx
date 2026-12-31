import React, { useEffect, useRef } from 'react';
import type { AgentProviderId } from '@shared/agent-provider-registry';
import { getProvider } from '@shared/agent-providers';
import type { AppSettings } from '@shared/app-settings';
import { getRetiredAgentName, resolveDefaultAgent } from '@shared/retired-agents';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { AgentSelector } from '@renderer/lib/components/agent-selector/agent-selector';
import { Button } from '@renderer/lib/ui/button';
import { SettingRow } from './SettingRow';

const DefaultAgentSettingsCard: React.FC = () => {
  const {
    value: defaultAgentValue,
    update,
    isLoading: loading,
    isSaving: saving,
  } = useAppSettingsKey('defaultAgent');

  const defaultAgent = resolveDefaultAgent(defaultAgentValue);
  const defaultName = getProvider(defaultAgent)?.name ?? defaultAgent;
  const retiredAgent = getRetiredAgentName(defaultAgentValue);

  const handleChange = (agent: AgentProviderId) => {
    update(agent as AppSettings['defaultAgent']);
  };

  // Keep goes away once pressed; the keyboard moves on to the choice it settled.
  const selectorRef = useRef<HTMLDivElement>(null);
  const keptRef = useRef(false);
  useEffect(() => {
    if (!keptRef.current || saving || retiredAgent) return;
    keptRef.current = false;
    selectorRef.current?.querySelector('button')?.focus();
  }, [saving, retiredAgent]);

  return (
    <SettingRow
      title="Default agent"
      description={
        retiredAgent
          ? `Your default was ${retiredAgent}, which Chord no longer supports. New work now starts with ${defaultName}. Keep it, or pick another agent.`
          : 'The agent that will be selected by default when creating a new work item.'
      }
      control={(labelling) => (
        <div className="flex flex-col items-end gap-2">
          <div ref={selectorRef} className="w-[183px] shrink-0">
            <AgentSelector
              {...labelling}
              value={defaultAgent}
              onChange={handleChange}
              disabled={loading || saving}
              className="w-full"
            />
          </div>
          {/* Picking the agent already shown is no change, so keeping it has its own button. */}
          {retiredAgent && (
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              aria-describedby={labelling['aria-describedby']}
              onClick={() => {
                keptRef.current = true;
                handleChange(defaultAgent);
              }}
            >
              Keep {defaultName}
            </Button>
          )}
        </div>
      )}
    />
  );
};

export default DefaultAgentSettingsCard;
