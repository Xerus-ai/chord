import { Check, FolderOpen } from 'lucide-react';
import { useCallback, useState } from 'react';
import { notifyReposChanged } from '@renderer/features/settings/create-repository';
import { useRepos } from '@renderer/lib/hooks/use-repos';
import { rpc } from '@renderer/lib/ipc';
import { Button } from '@renderer/lib/ui/button';
import {
  FooterAction,
  OnboardingSection,
  RowTile,
  SectionFooter,
  SectionRow,
  type OnboardingStepProps,
} from './onboarding-section';
import { SECTION_STATES } from './onboarding-state';

const folderTile = (
  <RowTile>
    <FolderOpen className="size-icon-md" strokeWidth={1.5} />
  </RowTile>
);

/**
 * Attaches local git repositories. The step is done once there is at least
 * one, including repositories attached before this run: a second account on a
 * shared machine, or a reinstall that kept the local database.
 */
export function OnboardingRepoSection({ index, isNext, step }: OnboardingStepProps) {
  const { repos } = useRepos();
  const [addError, setAddError] = useState<string | null>(null);
  const error = addError ?? (step.state === 'unknown' ? step.note : null);

  const handleBrowseRepo = useCallback(async () => {
    setAddError(null);
    try {
      const selectedPath = await rpc.app.openSelectDirectoryDialog({
        title: 'Select repository folder',
        message: 'Choose a local project folder to add to Chord',
      });
      if (!selectedPath) return;
      const segments = selectedPath.replace(/\\/g, '/').split('/');
      const alias = segments[segments.length - 1] ?? 'repo';
      const result = await rpc.repos.create({ path: selectedPath, alias });
      if (!result.success) {
        setAddError(`${result.error.path} is not a git repository.`);
        return;
      }
      notifyReposChanged();
    } catch (createError) {
      setAddError(createError instanceof Error ? createError.message : String(createError));
    }
  }, []);

  const browse = (
    <Button variant="outline" size="xs" onClick={() => void handleBrowseRepo()}>
      <FolderOpen />
      Browse…
    </Button>
  );

  return (
    <OnboardingSection
      index={index}
      isNext={isNext}
      title={step.title}
      meta={{ kind: 'estimate', label: '1 min' }}
      description="Each work item gets its own branch and worktree inside it."
      state={error ? 'error' : SECTION_STATES[step.state]}
      answer={
        repos.length > 0 && (
          <>
            <span className="font-medium text-text-muted">{repos[0].alias}</span>
            {repos.length > 1 && ` +${repos.length - 1}`}
          </>
        )
      }
      footer={
        error && (
          <SectionFooter tone="error">
            {error}
            {!addError && <FooterAction onClick={step.retry}>Retry</FooterAction>}
          </SectionFooter>
        )
      }
    >
      {repos.map((repo) => (
        <SectionRow
          key={repo.path}
          leading={folderTile}
          label={repo.alias}
          detail={repo.path}
          detailMono
          control={<Check className="size-icon-sm text-status-ok" strokeWidth={2.5} />}
        />
      ))}
      {repos.length > 0 ? (
        <SectionRow
          label={<span className="font-normal text-text-passive">Add another repository</span>}
          control={browse}
          className="min-h-12"
        />
      ) : (
        <SectionRow
          leading={folderTile}
          label="Project folder"
          detail="Any local git repository."
          control={browse}
        />
      )}
    </OnboardingSection>
  );
}
