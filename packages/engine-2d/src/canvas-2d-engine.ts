import Konva from 'konva';
import type { Transform2D } from '@cc-editor/core';
import type { DisplayNode2D, FloorDefinition, ProjectDocument } from '@cc-editor/project-model';

export interface Canvas2DEngineCallbacks {
  onSelectNode?: (nodeId: string | null) => void;
  onMoveNodeCommit?: (nodeId: string, before: Transform2D, after: Transform2D) => void;
}

interface NodeVisualEntry {
  nodeId: string;
  businessId: string;
  floorId: string;
  group: Konva.Group;
  body: Konva.Rect;
  label: Konva.Text;
  selectionOutline: Konva.Rect;
  alarmHalo: Konva.Circle;
  designColor: string;
}

export class Canvas2DEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: Canvas2DEngineCallbacks;
  private readonly stage: Konva.Stage;
  private readonly bgLayer = new Konva.Layer({ listening: false });
  private readonly designLayer = new Konva.Layer();
  private readonly statusLayer = new Konva.Layer({ listening: false });

  private readonly nodes = new Map<string, NodeVisualEntry>();
  private readonly businessIdToNodeId = new Map<string, string>();
  private readonly nodeTransforms = new Map<string, Transform2D>();
  private alarmSet = new Set<string>();
  private selectedNodeId: string | null = null;
  private activeFloorId: string = 'floor-f1';
  private editable = true;
  private floorMap = new Map<string, FloorDefinition>();
  private dragStartTransforms = new Map<string, Transform2D>();
  private pulseRafId: number | null = null;
  private pulsePhase = 0;
  private resizeObserver: ResizeObserver;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: Canvas2DEngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 220);

    this.stage = new Konva.Stage({
      container: container as HTMLDivElement,
      width,
      height
    });

    this.stage.add(this.bgLayer);
    this.stage.add(this.designLayer);
    this.stage.add(this.statusLayer);

    this.stage.on('click tap', (e) => {
      if (e.target === this.stage) {
        this.callbacks.onSelectNode?.(null);
      }
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    this.startAlarmPulseLoop();
  }

  public syncProject(doc: ProjectDocument, activeFloorId: string): void {
    this.activeFloorId = activeFloorId;
    this.floorMap = new Map(doc.floors.map((f) => [f.id, f]));

    this.fitFloorToViewport();
    this.drawFloorBackground();

    const nextIds = new Set(doc.nodes2D.map((n) => n.id));
    for (const [nid, entry] of this.nodes.entries()) {
      if (!nextIds.has(nid)) {
        entry.group.destroy();
        entry.alarmHalo.destroy();
        this.nodes.delete(nid);
        this.nodeTransforms.delete(nid);
      }
    }

    this.businessIdToNodeId.clear();
    for (const node of doc.nodes2D) {
      this.businessIdToNodeId.set(node.businessId, node.id);
      this.nodeTransforms.set(node.id, { ...node.transform });
      const existing = this.nodes.get(node.id);
      if (!existing) {
        this.nodes.set(node.id, this.createNodeVisual(node));
      } else {
        this.updateNodeVisual(existing, node);
      }
    }

    this.applyFloorVisibility();
    this.updateSelectionVisual();
    this.designLayer.batchDraw();
    this.statusLayer.batchDraw();
  }

  public setActiveFloor(floorId: string): void {
    this.activeFloorId = floorId;
    this.fitFloorToViewport();
    this.drawFloorBackground();
    this.applyFloorVisibility();
    this.designLayer.batchDraw();
    this.statusLayer.batchDraw();
  }

  public setEditable(editable: boolean): void {
    this.editable = editable;
    for (const entry of this.nodes.values()) {
      entry.group.draggable(editable);
      if (!editable) {
        entry.group.stopDrag();
      }
    }
    this.dragStartTransforms.clear();
  }

  public setSelectedNode(nodeId: string | null): void {
    this.selectedNodeId = nodeId;
    this.updateSelectionVisual();
    this.designLayer.batchDraw();
  }

  public setAlarmState(businessId: string, active: boolean): void {
    if (active) {
      this.alarmSet.add(businessId);
    } else {
      this.alarmSet.delete(businessId);
    }
    const nodeId = this.businessIdToNodeId.get(businessId);
    if (!nodeId) return;
    const entry = this.nodes.get(nodeId);
    if (!entry) return;

    if (active) {
      entry.body.fill('#ef4444');
      entry.alarmHalo.visible(entry.group.visible());
    } else {
      entry.body.fill(entry.designColor);
      entry.alarmHalo.visible(false);
    }
    this.designLayer.batchDraw();
    this.statusLayer.batchDraw();
  }

  public clearAllAlarms(): void {
    for (const bid of [...this.alarmSet]) {
      this.setAlarmState(bid, false);
    }
  }

  public resize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.stage.size({ width, height });
    this.fitFloorToViewport();
    this.drawFloorBackground();
    this.bgLayer.batchDraw();
  }

  private fitFloorToViewport(): void {
    const floor = this.floorMap.get(this.activeFloorId) ?? [...this.floorMap.values()][0];
    if (!floor) return;
    const width = this.stage.width();
    const height = this.stage.height();
    const slabW = floor.widthMeters * floor.scalePxPerMeter;
    const slabH = floor.depthMeters * floor.scalePxPerMeter;
    const scale = Math.min(1, (width - 36) / slabW, (height - 84) / slabH);
    const offsetX = width / 2 - floor.origin2D.x * scale;
    const offsetY = height / 2 + 12 - floor.origin2D.y * scale;
    this.stage.scale({ x: scale, y: scale });
    this.stage.position({ x: offsetX, y: offsetY });
  }

  public dispose(): void {
    this.disposed = true;
    if (this.pulseRafId !== null) {
      cancelAnimationFrame(this.pulseRafId);
      this.pulseRafId = null;
    }
    this.resizeObserver.disconnect();
    this.stage.destroy();
  }

  private drawFloorBackground(): void {
    this.bgLayer.destroyChildren();
    const floor = this.floorMap.get(this.activeFloorId) ?? [...this.floorMap.values()][0];
    if (!floor) return;

    const slabW = floor.widthMeters * floor.scalePxPerMeter;
    const slabH = floor.depthMeters * floor.scalePxPerMeter;
    const left = floor.origin2D.x - slabW / 2;
    const top = floor.origin2D.y - slabH / 2;

    // Floor boundary
    this.bgLayer.add(
      new Konva.Rect({
        x: left,
        y: top,
        width: slabW,
        height: slabH,
        fill: floor.code === 'F2' ? '#132743' : '#162033',
        stroke: floor.code === 'F2' ? '#60a5fa' : '#475569',
        strokeWidth: 2,
        cornerRadius: 6
      })
    );

    // 1-meter grid lines
    const step = floor.scalePxPerMeter;
    for (let x = left + step; x < left + slabW; x += step) {
      this.bgLayer.add(
        new Konva.Line({
          points: [x, top, x, top + slabH],
          stroke: '#1e293b',
          strokeWidth: 1
        })
      );
    }
    for (let y = top + step; y < top + slabH; y += step) {
      this.bgLayer.add(
        new Konva.Line({
          points: [left, y, left + slabW, y],
          stroke: '#1e293b',
          strokeWidth: 1
        })
      );
    }

    // Center crosshair
    this.bgLayer.add(
      new Konva.Line({
        points: [floor.origin2D.x - 10, floor.origin2D.y, floor.origin2D.x + 10, floor.origin2D.y],
        stroke: '#38bdf8',
        strokeWidth: 1,
        opacity: 0.5
      }),
      new Konva.Line({
        points: [floor.origin2D.x, floor.origin2D.y - 10, floor.origin2D.x, floor.origin2D.y + 10],
        stroke: '#38bdf8',
        strokeWidth: 1,
        opacity: 0.5
      })
    );

    // Header badge
    this.bgLayer.add(
      new Konva.Text({
        x: left + 10,
        y: top + 8,
        text: `2D 平面图 · ${this.activeFloorId === 'all' ? '全楼层叠加' : floor.name}`,
        fontSize: 12,
        fill: '#94a3b8'
      })
    );

    this.bgLayer.batchDraw();
  }

  private createNodeVisual(node: DisplayNode2D): NodeVisualEntry {
    const group = new Konva.Group({
      x: node.transform.x,
      y: node.transform.y,
      rotation: node.transform.rotation,
      draggable: this.editable
    });

    const w = node.transform.width;
    const h = node.transform.height;

    const selectionOutline = new Konva.Rect({
      x: -w / 2 - 5,
      y: -h / 2 - 5,
      width: w + 10,
      height: h + 10,
      stroke: '#facc15',
      strokeWidth: 2.5,
      dash: [5, 3],
      cornerRadius: 8,
      visible: false
    });

    const body = new Konva.Rect({
      x: -w / 2,
      y: -h / 2,
      width: w,
      height: h,
      fill: node.iconColor,
      stroke: '#e2e8f0',
      strokeWidth: 1.5,
      cornerRadius: 6,
      shadowColor: '#000',
      shadowBlur: 6,
      shadowOpacity: 0.35
    });

    const label = new Konva.Text({
      x: -44,
      y: h / 2 + 5,
      width: 88,
      align: 'center',
      text: node.label,
      fontSize: 11,
      fontStyle: 'bold',
      fill: '#f1f5f9'
    });

    group.add(selectionOutline, body, label);

    const alarmHalo = new Konva.Circle({
      x: node.transform.x,
      y: node.transform.y,
      radius: 30,
      stroke: '#ef4444',
      strokeWidth: 3,
      opacity: 0.85,
      visible: false
    });

    group.on('click tap', (e) => {
      e.cancelBubble = true;
      this.callbacks.onSelectNode?.(node.id);
    });

    group.on('dragstart', () => {
      if (!this.editable) {
        group.stopDrag();
        return;
      }
      const current = this.nodeTransforms.get(node.id) ?? { ...node.transform };
      this.dragStartTransforms.set(node.id, { ...current });
      this.callbacks.onSelectNode?.(node.id);
    });

    group.on('dragmove', () => {
      alarmHalo.position({ x: group.x(), y: group.y() });
      this.statusLayer.batchDraw();
    });

    group.on('dragend', () => {
      if (!this.editable) {
        this.dragStartTransforms.delete(node.id);
        return;
      }
      const before = this.dragStartTransforms.get(node.id);
      this.dragStartTransforms.delete(node.id);
      const after: Transform2D = {
        x: Math.round(group.x() * 100) / 100,
        y: Math.round(group.y() * 100) / 100,
        rotation: group.rotation(),
        width: w,
        height: h
      };
      this.nodeTransforms.set(node.id, after);
      if (before && (Math.abs(before.x - after.x) > 0.5 || Math.abs(before.y - after.y) > 0.5)) {
        this.callbacks.onMoveNodeCommit?.(node.id, before, after);
      }
    });

    this.designLayer.add(group);
    this.statusLayer.add(alarmHalo);

    return {
      nodeId: node.id,
      businessId: node.businessId,
      floorId: node.floorId,
      group,
      body,
      label,
      selectionOutline,
      alarmHalo,
      designColor: node.iconColor
    };
  }

  private updateNodeVisual(entry: NodeVisualEntry, node: DisplayNode2D): void {
    entry.floorId = node.floorId;
    entry.designColor = node.iconColor;
    entry.group.position({ x: node.transform.x, y: node.transform.y });
    entry.group.rotation(node.transform.rotation);
    entry.group.visible(node.visible);
    entry.label.text(node.label);
    entry.alarmHalo.position({ x: node.transform.x, y: node.transform.y });
    entry.body.fill(this.alarmSet.has(node.businessId) ? '#ef4444' : node.iconColor);
  }

  private applyFloorVisibility(): void {
    for (const entry of this.nodes.values()) {
      const visible = this.activeFloorId === 'all' || entry.floorId === this.activeFloorId;
      entry.group.visible(visible);
      entry.alarmHalo.visible(visible && this.alarmSet.has(entry.businessId));
    }
  }

  private updateSelectionVisual(): void {
    for (const [nid, entry] of this.nodes.entries()) {
      entry.selectionOutline.visible(nid === this.selectedNodeId);
    }
  }

  private startAlarmPulseLoop(): void {
    const step = () => {
      if (this.disposed) return;
      this.pulseRafId = requestAnimationFrame(step);
      if (this.alarmSet.size === 0) return;

      this.pulsePhase += 0.06;
      const t = (Math.sin(this.pulsePhase) + 1) * 0.5;
      for (const bid of this.alarmSet) {
        const nid = this.businessIdToNodeId.get(bid);
        if (!nid) continue;
        const entry = this.nodes.get(nid);
        if (!entry || !entry.group.visible()) continue;
        entry.alarmHalo.radius(26 + t * 18);
        entry.alarmHalo.opacity(0.95 - t * 0.65);
      }
      this.statusLayer.batchDraw();
    };
    step();
  }
}
