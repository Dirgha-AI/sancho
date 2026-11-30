import type { RouteName } from "./ui/routes";

/**
 * The destination a reset or a reminder returns to. The route table in
 * `ui/routes.ts` owns the list; this module only names the type.
 */
export type ScreenId = RouteName;

export interface Route {
  readonly screen: ScreenId;
}
