import { useMemo, type ReactNode } from "react";
import {
  createWidgetRegistry,
  WidgetDock,
  type DockedWidgetBinding,
  type SurfaceKind,
} from "../widget-shell";

import {
  assertBirthCeremonyProjectionV1,
  type BirthCeremonyProjectionV1,
} from "./contract-v1";
import { BirthProgressionWidget } from "./BirthProgressionWidget";
import { BirthMomentWidget } from "./BirthMomentWidget";
import { BirthThresholdWidget } from "./BirthThresholdWidget";
import { BirthBecomingBarWidget } from "./BirthBecomingBarWidget";
import {
  birthBecomingBarWidgetDescriptor,
  birthMomentWidgetDescriptor,
  birthProgressionWidgetDescriptor,
  birthThresholdWidgetDescriptor,
} from "./descriptors";

const BIRTH_CHILD_REGISTRY = createWidgetRegistry([
  birthProgressionWidgetDescriptor,
  birthMomentWidgetDescriptor,
  birthThresholdWidgetDescriptor,
  birthBecomingBarWidgetDescriptor,
]);

export type BirthCeremonyLayout = "rail" | "compact";

export interface BirthCeremonyWidgetProps {
  app: string;
  surface: SurfaceKind;
  projection: BirthCeremonyProjectionV1;
  layout?: BirthCeremonyLayout;
  activeMomentId?: string | null;
  onSelectMoment?: (id: string) => void;
  onEditField?: (fieldId: string, value: string | readonly string[]) => void;
  onAction: (actionId: string) => void;
  onOpenSheet?: () => void;
  portrait?: ReactNode;
  className?: string;
}
export function BirthCeremonyWidget({
  app,
  surface,
  projection,
  layout = "rail",
  activeMomentId = null,
  onSelectMoment,
  onEditField,
  onAction,
  onOpenSheet,
  portrait,
  className,
}: BirthCeremonyWidgetProps) {
  assertBirthCeremonyProjectionV1(projection);
  const compact = layout === "compact";
  const active = useMemo(
    () => projection.moments.find((moment) => moment.id === activeMomentId) ?? null,
    [projection.moments, activeMomentId],
  );

  const placements = useMemo<DockedWidgetBinding[]>(() => {
    if (compact) {
      return [{
        id: "birth-becoming-bar",
        bind: () => (
          <BirthBecomingBarWidget
            projection={projection}
            onOpen={onOpenSheet ?? (() => undefined)}
            onAction={onAction}
          />
        ),
      }];
    }
    if (projection.createdAgent) {
      return [{
        id: "birth-threshold",
        bind: () => <BirthThresholdWidget projection={projection} onAction={onAction} />,
      }];
    }
    return [
      {
        id: "birth-progression",
        bind: () => (
          <BirthProgressionWidget
            projection={projection}
            activeMomentId={activeMomentId}
            onSelectMoment={onSelectMoment}
          />
        ),
      },
      ...(active
        ? [{
          id: "birth-moment",
          bind: () => (
            <BirthMomentWidget
              moment={active}
              onEditField={onEditField}
              busy={projection.phase === "creating"}
            />
          ),
        }]
        : []),
      {
        id: "birth-threshold",
        bind: () => <BirthThresholdWidget projection={projection} onAction={onAction} />,
      },
    ];
  }, [
    active,
    activeMomentId,
    compact,
    onAction,
    onEditField,
    onOpenSheet,
    onSelectMoment,
    projection,
  ]);

  if (projection.phase === "invitation") {
    const begin = projection.actions.find((action) => action.tone === "primary");
    return (
      <aside
        className={["se-birth-ceremony", className].filter(Boolean).join(" ")}
        data-widget-meta="birth-ceremony"
        data-layout={layout}
      >
        <section className="se-birth-invitation" aria-label="Begin creating an agent">
          <p className="se-birth-eyebrow">{projection.introduction.eyebrow}</p>
          <p className="se-birth-invitation__body">{projection.introduction.body}</p>
          {begin ? (
            <button
              type="button"
              className="se-birth-confirm"
              disabled={begin.disabled}
              onClick={() => onAction(begin.id)}
            >
              {begin.label}
            </button>
          ) : null}
        </section>
      </aside>
    );
  }

  if (compact) {
    return (
      <div
        className={["se-birth-ceremony-bar", className].filter(Boolean).join(" ")}
        data-widget-meta="birth-ceremony"
        data-layout="compact"
        data-stage={projection.phase}
      >
        <WidgetDock
          app={`${app}:birth-ceremony`}
          surface={surface}
          registry={BIRTH_CHILD_REGISTRY}
          placements={placements}
        />
      </div>
    );
  }

  return (
    <aside
      className={["se-birth-ceremony", className].filter(Boolean).join(" ")}
      data-widget-meta="birth-ceremony"
      data-layout="rail"
      data-stage={projection.phase}
    >
      {portrait && !projection.createdAgent ? <div className="se-birth-portrait">{portrait}</div> : null}
      <WidgetDock
        app={`${app}:birth-ceremony`}
        surface={surface}
        registry={BIRTH_CHILD_REGISTRY}
        placements={placements}
      />
    </aside>
  );
}
