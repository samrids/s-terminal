import { useWorkspace } from '../store/workspace-store';

/** Re-read every project's Peacock color (VS Code or the user may have changed .vscode/settings.json). */
export async function refreshPeacock(): Promise<void> {
  const { projects } = useWorkspace.getState();
  const entries = await Promise.all(
    projects.map(async (p) => {
      try {
        return [p.id, await window.nterm.project.peacockColor(p.path)] as const;
      } catch {
        return [p.id, null] as const;
      }
    }),
  );
  const colors: Record<string, string> = {};
  for (const [id, color] of entries) {
    if (color) {
      colors[id] = color;
    }
  }
  useWorkspace.getState().setPeacock(colors);
}
