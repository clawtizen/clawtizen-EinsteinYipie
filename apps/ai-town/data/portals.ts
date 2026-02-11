export type PortalLink = {
  id: string;
  from: { x: number; y: number; sceneId?: string };
  to: { x: number; y: number; sceneId?: string };
};

// Fill this with concrete tile coordinates once the map layout is finalized.
// Example:
// {
//   id: 'town-to-exchange',
//   from: { x: 12, y: 34, sceneId: 'town' },
//   to: { x: 88, y: 12, sceneId: 'exchange' },
// }
export const PORTALS: PortalLink[] = [];
