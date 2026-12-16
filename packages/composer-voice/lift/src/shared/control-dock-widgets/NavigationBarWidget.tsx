import { SemanticIcon, type SemanticIconName } from "./SemanticIcon";

export interface NavigationBarItem {
  id: string;
  label: string;
  icon?: SemanticIconName;
}

export interface NavigationBarWidgetProps {
  items: readonly NavigationBarItem[];
  activeId?: string | null;
  onSelect: (id: string) => void;
  variant?: "chrome" | "dock";
  className?: string;
  label?: string;
}

export function NavigationBarWidget({
  items,
  activeId,
  onSelect,
  variant = "dock",
  className,
  label = "Workspace",
}: NavigationBarWidgetProps) {
  return (
    <nav
      className={["se-navigation-bar-widget", `se-navigation-${variant}`, className].filter(Boolean).join(" ")}
      data-widget-body="navigation-bar"
      aria-label={label}
    >
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            aria-current={active ? "page" : undefined}
          >
            {item.icon ? <SemanticIcon name={item.icon} /> : null}
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
