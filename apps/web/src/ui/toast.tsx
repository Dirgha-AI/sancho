import { Toast } from "@base-ui/react/toast";
import { X } from "@phosphor-icons/react";
import type * as React from "react";
import { cn } from "@/ui/utils";

/**
 * Toast notifications on the Base UI Toast primitive (FINAL-PLAN cross-spec contract: no sonner).
 * Wrap the app once in `ToastProvider`, then render `ToastRegion` inside it. Add messages with
 * `useToastManager().add({ title, description })`. Dismiss text is passed in, so it can be shown in the
 * active language.
 */

export interface ToastProviderProps {
  readonly children: React.ReactNode;
  /** Auto-dismiss time in ms. 0 keeps the toast until the user closes it. */
  readonly timeout?: number;
  readonly limit?: number;
}

export function ToastProvider({ children, timeout = 0, limit = 3 }: ToastProviderProps): React.JSX.Element {
  return (
    <Toast.Provider timeout={timeout} limit={limit}>
      {children}
    </Toast.Provider>
  );
}

export const useToastManager = Toast.useToastManager;

export interface ToastRegionProps {
  /** Accessible name of the dismiss control, in the active language. */
  readonly dismissLabel: string;
  readonly className?: string;
}

export function ToastRegion({ dismissLabel, className }: ToastRegionProps): React.JSX.Element {
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Portal>
      <Toast.Viewport
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-sm flex-col gap-2 p-4",
          className,
        )}
      >
        {toasts.map((toast) => (
          <Toast.Root
            key={toast.id}
            toast={toast}
            data-slot="toast"
            className="rounded-xl bg-popover text-popover-foreground shadow-lg ring-1 ring-border"
          >
            <Toast.Content className="flex items-start gap-3 p-4">
              <div className="min-w-0 flex-1">
                <Toast.Title className="text-base font-medium" />
                <Toast.Description className="text-sm text-muted-foreground" />
              </div>
              <Toast.Close
                aria-label={dismissLabel}
                className={cn(
                  "inline-flex min-h-14 min-w-14 shrink-0 items-center justify-center rounded-lg",
                  "focus-visible:ring-4 focus-visible:ring-ring focus-visible:outline-none",
                )}
              >
                <X aria-hidden="true" size={20} />
              </Toast.Close>
            </Toast.Content>
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
