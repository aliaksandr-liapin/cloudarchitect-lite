import {
  Handle,
  NodeResizer,
  Position,
  useOptionsStore,
  useViewportStore,
  type NodeProps,
} from '@xyflow/react';
import { useEffect } from 'react';
import { MIN_CONTAINER_SIZE, MIN_NODE_SIZE } from './layout';
import { markScale, type Mark } from './findingMarks';
import type { AdviceMark } from './adviceMarks';
import type { ContainerNodeData, ServiceNodeData } from './layout';

export type ResizeRect = { x: number; y: number; width: number; height: number };
/** Editing hooks `App` attaches to the nodes `toFlow` builds. */
export type EditableData = {
  resizable?: boolean;
  onResized?: (id: string, rect: ResizeRect) => void;
  /** Containers only: the smallest box that still holds their children. */
  minSize?: { width: number; height: number };
  /** Containers only: whether a proposed box still holds the children plus padding. */
  fits?: (rect: ResizeRect) => boolean;
  /** Data URL of the official icon, once the pack is ready; absent means a generic tile. */
  iconUrl?: string;
  /** This component's findings, if any; the marker opens them in the Findings window. */
  mark?: Mark;
  onMark?: (id: string) => void;
  /** This component's open second-opinion advice, if any; the marker opens the Second opinion window. */
  advice?: AdviceMark;
  onAdvice?: (id: string) => void;
};

/**
 * Keeps finding markers readable when the canvas is zoomed out, by setting `--mark-scale` on the
 * flow. Render it inside `<ReactFlow>`.
 */
export function MarkScale() {
  const zoom = useViewportStore((s) => s.transform[2]);
  const flow = useOptionsStore((s) => s.domNode);
  useEffect(() => {
    flow?.style.setProperty('--mark-scale', String(markScale(zoom)));
  }, [flow, zoom]);
  return null;
}

/** A corner marker for a component's findings: red !, amber !, or blue i, worst first. */
export function FindingMark({ mark, onClick }: { mark: Mark; onClick?: () => void }) {
  const n = mark.lines.length;
  return (
    <button
      type="button"
      className={`mark mark-${mark.severity} nodrag nopan`}
      title={mark.lines.join('\n')}
      aria-label={`${n} finding${n === 1 ? '' : 's'}: ${mark.lines.join('; ')}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
    >
      {mark.severity === 'info' ? 'i' : '!'}
    </button>
  );
}

/**
 * A top-left speech-bubble marker for a component's open advice, with the count. Its shape and
 * colour differ from the check markers on purpose: advice is AI opinion, not a rule result.
 */
export function AdviceMarker({ mark, onClick }: { mark: AdviceMark; onClick?: () => void }) {
  const what = `${mark.count} piece${mark.count === 1 ? '' : 's'} of advice`;
  const label = mark.outdated ? `${what}, some outdated` : what;
  return (
    <button
      type="button"
      className={`advice-mark nodrag nopan${mark.outdated ? ' is-outdated' : ''}`}
      title={`Second opinion: ${label}`}
      aria-label={`Second opinion: ${label}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
    >
      {mark.count}
    </button>
  );
}

/**
 * Service node. Shows the official icon (unaltered, on a neutral tile) when `iconUrl` is set; nodes
 * without one (unresolved, external, or icons not downloaded) show a generic tile that is visibly
 * marked as generic — never a look-alike of an official icon.
 */
export function ServiceNode({ id, data, selected }: NodeProps) {
  const { node, displayName, variant, resizable, onResized, iconUrl, mark, onMark } =
    data as ServiceNodeData & EditableData;
  const { advice, onAdvice } = data as EditableData;
  const unresolved = variant === 'unresolved';
  const service = unresolved ? `${displayName} · not in verified catalog` : displayName;
  return (
    <div className={`svc ${selected ? 'is-selected' : ''} is-${variant}`}>
      <NodeResizer
        isVisible={Boolean(selected && resizable)}
        minWidth={MIN_NODE_SIZE.width}
        minHeight={MIN_NODE_SIZE.height}
        onResizeEnd={(_, p) => onResized?.(id, p)}
      />
      <Handle type="target" position={Position.Left} />
      {iconUrl ? (
        <div className="svc-icon is-official">
          <img src={iconUrl} alt="" draggable={false} />
        </div>
      ) : (
        <div className="svc-icon" aria-hidden="true" title="Generic icon">
          {unresolved ? '?' : variant === 'external' ? '○' : '▢'}
        </div>
      )}
      <div className="svc-text">
        <div className="svc-label" title={node.label}>
          {node.label}
        </div>
        <div className="svc-service" title={service}>
          {service}
        </div>
      </div>
      <Handle type="source" position={Position.Right} />
      {mark && <FindingMark mark={mark} onClick={() => onMark?.(id)} />}
      {advice && <AdviceMarker mark={advice} onClick={() => onAdvice?.(id)} />}
    </div>
  );
}

export function ContainerNode({ id, data, selected }: NodeProps) {
  const {
    container,
    resizable,
    onResized,
    minSize,
    fits,
    iconUrl,
    mark,
    onMark,
    advice,
    onAdvice,
  } = data as ContainerNodeData & EditableData;
  const subnet = container.properties?.subnetType;
  return (
    <div
      className={`ctr ctr-${container.kind} ${subnet ? `ctr-${subnet}` : ''} ${selected ? 'is-selected' : ''}`}
    >
      <NodeResizer
        isVisible={Boolean(selected && resizable)}
        minWidth={minSize?.width ?? MIN_CONTAINER_SIZE.width}
        minHeight={minSize?.height ?? MIN_CONTAINER_SIZE.height}
        shouldResize={(_, p) => fits?.(p) ?? true}
        onResizeEnd={(_, p) => onResized?.(id, p)}
      />
      <div className="ctr-label">
        {iconUrl && <img className="ctr-icon" src={iconUrl} alt="" draggable={false} />}
        {container.label}
        <span className="ctr-kind">{subnet ? `${subnet} subnet` : container.kind}</span>
      </div>
      {mark && <FindingMark mark={mark} onClick={() => onMark?.(id)} />}
      {advice && <AdviceMarker mark={advice} onClick={() => onAdvice?.(id)} />}
    </div>
  );
}

export const nodeTypes = { service: ServiceNode, container: ContainerNode };
