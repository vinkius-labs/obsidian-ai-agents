/* Mounts the real SessionsView against a fake store so the view suite can
 * count what one render actually draws. The knowledge peer is a stub: the
 * sessions view never reads it. */
import { SessionsView } from '../src/views/sidebar';
import type { VinkiusStore } from '../src/state';
import type { SurfaceContext } from '../src/views/context';

export function mountSidebar(store: unknown): SessionsView {
  return new SessionsView({} as never, {
    store: store as VinkiusStore,
    client: {} as never,
    knowledgeSync: {} as never,
    isSignedIn: () => true,
    openChat: () => {},
    signIn: () => {},
  } satisfies SurfaceContext);
}