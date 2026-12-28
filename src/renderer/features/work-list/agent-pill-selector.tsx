import { ChevronDown } from 'lucide-react';
import { useMemo } from 'react';
import { type AgentProviderId } from '@shared/agent-provider-registry';
import { AGENT_PROVIDERS } from '@shared/agent-providers';
import { dependenciesStore } from '@renderer/lib/stores/app-state';
import { useResourceData } from '@renderer/lib/stores/use-resource';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@renderer/lib/ui/dropdown-menu';

/** Which installed agent a new work item starts with: the create forms' picker. */
export function AgentPillSelector({
  selected,
  onSelect,
}: {
  selected: AgentProviderId;
  onSelect: (id: AgentProviderId) => void;
}) {
  const { data: localData } = useResourceData(dependenciesStore.local);
  const visibleProviders = useMemo(() => {
    const installedIds = new Set(
      Object.entries(localData ?? {})
        .filter(([, s]) => s.status === 'available' && s.category === 'agent')
        .map(([id]) => id)
    );
    installedIds.add(selected);
    return AGENT_PROVIDERS.filter((p) => installedIds.has(p.id));
  }, [localData, selected]);
  const selectedName = AGENT_PROVIDERS.find((p) => p.id === selected)?.name ?? selected;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Agent: ${selectedName}`}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-transparent px-2 py-1 text-tiny tracking-tiny text-text-muted outline-none transition-colors hover:border-text-passive hover:text-text focus-visible:border-selected-border data-popup-open:border-text-passive"
      >
        {selectedName}
        <ChevronDown className="size-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-52">
        <DropdownMenuRadioGroup value={selected} onValueChange={onSelect}>
          {visibleProviders.map((provider) => (
            <DropdownMenuRadioItem
              key={provider.id}
              value={provider.id}
              closeOnClick
              className="text-tiny tracking-tiny"
            >
              {provider.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
