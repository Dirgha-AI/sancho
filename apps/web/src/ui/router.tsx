import { createContext, useContext, type AnchorHTMLAttributes, type MouseEvent } from "react";

export type Navigate = (path: string) => void;

export const NavigationContext = createContext<Navigate | null>(null);

export function useNavigate(): Navigate | null {
  return useContext(NavigationContext);
}

/**
 * Internal link: keeps a real href for opening in a new tab and for assistive tech,
 * but navigates on the client so a click does not reload the app or depend on the
 * host rewriting deep links.
 */
export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }): React.JSX.Element {
  const navigate = useContext(NavigationContext);
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (navigate === null || event.defaultPrevented) {
      return;
    }
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    navigate(href);
  };
  return <a href={href} onClick={handleClick} {...rest} />;
}
