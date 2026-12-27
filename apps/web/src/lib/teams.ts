/** Board colour per franchise, keyed by id because admins can rename teams. Each pair passes AA for text. */
const COLOURS: Record<string, { board: string; ink: string }> = {
  bangalore: { board: '#14633a', ink: '#ffffff' },
  kochi: { board: '#0b6170', ink: '#ffffff' },
  jaipur: { board: '#9c1656', ink: '#ffffff' },
  chennai: { board: '#f2b705', ink: '#1c1400' },
  kolkata: { board: '#4b2e83', ink: '#ffffff' },
  delhi: { board: '#a8231c', ink: '#ffffff' },
};

export const teamColours = (id: string | undefined) =>
  COLOURS[id ?? ''] ?? { board: '#1f3a5f', ink: '#ffffff' };
