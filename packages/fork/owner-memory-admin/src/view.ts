/**
 * What the Memory page reads from the Host routes, shared by both halves of this package (no Node imports: the browser
 * half reads this file too). The wire types belong to the service that answers the route, `@deepseek-ai/dsh-owner-memory/view`,
 * and are re-exported type-only; a bundled page may not import another plugin's values, so the few constants the page
 * reads are declared here and a test keeps them equal to the service's.
 */

export type {
  ActionResult, Category, CurationView, DetailView, DuplicateGroupView, EntryView, FeedbackView, GuardOverview, MemoryAction,
  MemoryQuery, MemoryView, PendingView, SuggestionView,
} from '@deepseek-ai/dsh-owner-memory/view'

/** Memory categories; `CATEGORIES` of `@deepseek-ai/dsh-owner-memory/view`. */
export const CATEGORIES = ['instructions', 'preferences', 'identity', 'career', 'projects'] as const
/** Document-relative form of the Memory route the browser fetches; `MEMORY_ROUTE` of `@deepseek-ai/dsh-owner-memory/view`. */
export const MEMORY_ROUTE = 'api/owner-memory'
/** Document-relative route of the content guard's overview; `GUARD_ROUTE` of `@deepseek-ai/dsh-owner-memory/view`. */
export const GUARD_ROUTE = 'api/content-guard'
/** Entries the list shows per page; `PAGE_SIZE` of `@deepseek-ai/dsh-owner-memory/view`. */
export const PAGE_SIZE = 20
