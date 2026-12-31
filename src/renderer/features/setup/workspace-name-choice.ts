import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface KeptWorkspaceNames {
  kept: Record<string, true>;
}

/**
 * The workspaces whose current name the user chose, by org id: they kept the
 * one generated at sign-in, or typed one that looks generated. The name alone
 * cannot say so, and the server has no field for it, so it is this machine's.
 */
export const useKeptWorkspaceNames = create<KeptWorkspaceNames>()(
  persist(() => ({ kept: {} }), { name: 'chord:kept-workspace-names' })
);

export function keepWorkspaceName(orgId: string): void {
  useKeptWorkspaceNames.setState((state) => ({ kept: { ...state.kept, [orgId]: true } }));
}
