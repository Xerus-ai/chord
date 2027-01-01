import type { AgentProviderId } from './agent-provider-registry';
import type { PreferredArtifactFormat } from './artifact-formats';
import type { ConfluenceUpdateMode } from './confluence';
import type { GitAiSettings } from './git-ai';
import type { CompareBaseMode, SourceControlGroupOrder } from './git-settings';
import type { OpenInAppId } from './open-in-apps';
import type { WorktreeSourceSettings } from './worktree-sources';

/**
 * The app's settings as main stores them and the renderer edits them. The shapes live here so the
 * renderer never imports main; main's `appSettingsSchema` validates them and says what each setting
 * does, and app-settings-shape.test.ts holds its inferred type equal to `AppSettings`.
 */

export interface NotificationSettings {
  enabled: boolean;
  sound: boolean;
  osNotifications: boolean;
  soundFocusMode: 'always' | 'unfocused';
}

export type Theme = 'chord-light' | 'chord-dark' | null;

/** One agent CLI's command and flags, where the user changed them. */
export interface ProviderCustomConfig {
  cli?: string;
  resumeFlag?: string;
  defaultArgs?: string[];
  autoApproveFlag?: string;
  initialPromptFlag?: string;
  sessionIdFlag?: string;
  extraArgs?: string;
  env?: Record<string, string>;
}

/** The shortcut of each action; null when the user removed it. */
interface KeyboardSettings {
  commandPalette?: string | null;
  fileFinder?: string | null;
  settings?: string | null;
  toggleLeftSidebar?: string | null;
  toggleRightSidebar?: string | null;
  toggleTheme?: string | null;
  closeModal?: string | null;
  nextWorkItem?: string | null;
  prevWorkItem?: string | null;
  newWorkItem?: string | null;
  newRepository?: string | null;
  openInEditor?: string | null;
  taskViewAgents?: string | null;
  taskViewDiff?: string | null;
  taskViewEditor?: string | null;
  tabNext?: string | null;
  tabPrev?: string | null;
  tabClose?: string | null;
  newConversation?: string | null;
  newTerminal?: string | null;
  cycleEffort?: string | null;
  focusChat?: string | null;
  confirm?: string | null;
}

/** A type, not an interface: main builds it from entries, which needs its implicit index signature. */
export type AppSettings = {
  localProject: {
    defaultProjectsDirectory: string;
    defaultWorktreeDirectory: string;
    branchPrefixMode: 'username' | 'custom' | 'none';
    branchPrefix: string;
    branchPrefixUsername: string | null;
  };
  git: {
    compareBase: CompareBaseMode;
    sourceControlGroupOrder: SourceControlGroupOrder;
  };
  gitAi: GitAiSettings;
  worktreeSources: WorktreeSourceSettings;
  tasks: { autoTrustWorktrees: boolean };
  agentLaunch: { openAgentsIn: 'chat' | 'terminal' };
  agentDefaultPermissionModes: Partial<Record<AgentProviderId, string>>;
  defaultAgent: AgentProviderId;
  reviewPrompt: string;
  keyboard: KeyboardSettings;
  notifications: NotificationSettings;
  theme: Theme;
  openIn: { default: OpenInAppId; hidden: OpenInAppId[] };
  interface: {
    taskHoverAction: 'delete' | 'archive';
    autoRightSidebarBehavior: boolean;
  };
  terminal: { fontFamily?: string; autoCopyOnSelection: boolean };
  browserPreview: { enabled: boolean };
  teamPulse: { model: string };
  qualityGates: {
    requireReviewBeforeMerge: boolean;
    requirePassingTests: boolean;
    requirePlanningDoc: boolean;
    requireHumanApproval: boolean;
  };
  artifacts: {
    enabled: boolean;
    preferredFormat: PreferredArtifactFormat;
    confluenceDefaultSpaceKey: string | null;
    confluenceUpdateMode: ConfluenceUpdateMode;
    confirmDeleteShared: boolean;
  };
  sharing: { defaultWorkItemAccess: 'invited' | 'team_view' };
  desktopCompatibility: { requiredMinimum: string | null };
  featureFlags: { served: Record<string, boolean> | null };
};

export type AppSettingsKey = keyof AppSettings;
