import React from 'react';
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

  return (
    <SettingRow
      title="Default agent"
      description={
        retiredAgent
          ? `Your default was ${retiredAgent}, which Chord no longer supports. New work starts with ${defaultName} until you pick another agent.`
          : 'The agent that will be selected by default when creating a new task.'
      }
      control={(labelling) => (
        <>
          {/* Picking the agent already shown is no change, so keeping it has its own button. */}
          {retiredAgent && (
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => handleChange(defaultAgent)}
            >
              Keep {defaultName}
            </Button>
          )}
          <div className="w-[183px] shrink-0">
            <AgentSelector
              {...labelling}
              value={defaultAgent}
              onChange={handleChange}
              disabled={loading || saving}
              className="w-full"
            />
          </div>
        </>
      )}
    />
  );
};

export default DefaultAgentSettingsCard;
