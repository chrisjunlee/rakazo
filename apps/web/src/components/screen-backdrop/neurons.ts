import type { Rect } from "./letterbox";

// Canvas pixels are 3 CSS pixels wide, drawn without smoothing, so every dot is a hard square.
const SCALE = 1 / 3;
const LINK = 22;
const PER_AREA = 1 / 260;
const MAX_NODES = 70;
const BANDS = 6;

/** What the network draws from: the bars in canvas pixels and how busy the screen is. */
export type NeuronFrame = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  bars: Rect[];
  /** Seconds since the backdrop started, and since the last frame. */
  time: number;
  delta: number;
  /** 0 (an idle screen) to 1 (a screen redrawing fast). */
  energy: number;
  /** The bot's identity color. */
  tint: string;
};

export type Neurons = {
  /** Canvas pixels per CSS pixel. */
  scale: number;
  /** Frames per second at most while the screen is busy, and while it is idle. */
  fps: number;
  idleFps: number;
  draw(frame: NeuronFrame): void;
};

type Node = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  bar: Rect;
  fire: number;
  phase: number;
};

/** Pixel dots drifting in the bars, linked to their neighbours; screen activity fires them. */
export function create(): Neurons {
  let nodes: Node[] = [];
  let layout = "";
  let pulseDebt = 0;
  // Charges on their way along a link, so a pulse is seen travelling.
  let queued: { node: Node; strength: number; at: number }[] = [];

  function seed(bars: Rect[]) {
    nodes = [];
    for (const bar of bars) {
      const count = Math.min(MAX_NODES, Math.max(6, Math.round(bar.width * bar.height * PER_AREA)));
      for (let i = 0; i < count; i += 1) {
        const angle = Math.random() * Math.PI * 2;
        nodes.push({
          x: bar.x + Math.random() * bar.width,
          y: bar.y + Math.random() * bar.height,
          vx: Math.cos(angle),
          vy: Math.sin(angle),
          bar,
          fire: 0,
          phase: Math.random() * Math.PI * 2,
        });
      }
    }
  }

  function fire(node: Node, strength: number, time: number) {
    if (node.fire >= strength) return;
    node.fire = strength;
    if (strength < 0.25) return;
    // The nearest neighbours catch a weaker charge a moment later.
    for (const other of nodes) {
      if (other === node || other.bar !== node.bar) continue;
      const dx = other.x - node.x;
      const dy = other.y - node.y;
      if (dx * dx + dy * dy < LINK * LINK && Math.random() < 0.6)
        queued.push({
          node: other,
          strength: strength * 0.66,
          at: time + 0.22 + Math.random() * 0.18,
        });
    }
  }

  return {
    scale: SCALE,
    fps: 15,
    idleFps: 6,
    draw({ ctx, width, height, bars, time, delta, energy, tint }: NeuronFrame) {
      const key = bars.map((bar) => `${bar.x},${bar.y},${bar.width},${bar.height}`).join("|");
      if (key !== layout) {
        layout = key;
        seed(bars);
        queued = [];
      }
      const speed = 0.7 + energy * 3.5;
      pulseDebt += delta * energy * 1.4;
      while (pulseDebt >= 1 && nodes.length) {
        pulseDebt -= 1;
        fire(nodes[Math.floor(Math.random() * nodes.length)] as Node, 1, time);
      }
      const due = queued.filter((charge) => charge.at <= time);
      queued = queued.filter((charge) => charge.at > time);
      for (const charge of due) fire(charge.node, charge.strength, time);

      for (const node of nodes) {
        // A slow wander keeps the drift alive without any two dots moving in step.
        const turn = Math.sin(time * 0.15 + node.phase) * 0.25 * delta;
        const { vx, vy } = node;
        node.vx = vx * Math.cos(turn) - vy * Math.sin(turn);
        node.vy = vx * Math.sin(turn) + vy * Math.cos(turn);
        node.x += node.vx * speed * delta;
        node.y += node.vy * speed * delta;
        const { bar } = node;
        if (node.x < bar.x || node.x > bar.x + bar.width) node.vx *= -1;
        if (node.y < bar.y || node.y > bar.y + bar.height) node.vy *= -1;
        node.x = Math.min(bar.x + bar.width, Math.max(bar.x, node.x));
        node.y = Math.min(bar.y + bar.height, Math.max(bar.y, node.y));
        node.fire = Math.max(0, node.fire - delta * 0.7);
      }

      ctx.clearRect(0, 0, width, height);
      ctx.lineWidth = 1;
      ctx.strokeStyle = tint;
      // Links are stroked in a few brightness bands, one path each, rather than one by one.
      const paths = Array.from({ length: BANDS }, () => new Path2D());
      const drawn = new Array<boolean>(BANDS).fill(false);
      for (let i = 0; i < nodes.length; i += 1) {
        const a = nodes[i] as Node;
        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = nodes[j] as Node;
          if (a.bar !== b.bar) continue;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const distance = dx * dx + dy * dy;
          if (distance > LINK * LINK) continue;
          const near = 1 - Math.sqrt(distance) / LINK;
          const charge = Math.min(a.fire, b.fire);
          const alpha = Math.min(1, near * (0.14 + energy * 0.1) + charge * near * 0.8);
          const band = Math.min(BANDS - 1, Math.floor(alpha * BANDS));
          const path = paths[band] as Path2D;
          path.moveTo(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5);
          path.lineTo(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5);
          drawn[band] = true;
        }
      }
      for (let band = 0; band < BANDS; band += 1) {
        if (!drawn[band]) continue;
        ctx.globalAlpha = (band + 0.5) / BANDS;
        ctx.stroke(paths[band] as Path2D);
      }
      for (const node of nodes) {
        const glow = 0.28 + Math.sin(time * 0.5 + node.phase) * 0.1 + energy * 0.2;
        const x = Math.round(node.x);
        const y = Math.round(node.y);
        ctx.fillStyle = tint;
        if (node.fire > 0.05) {
          ctx.globalAlpha = Math.min(1, node.fire);
          ctx.fillRect(x - 1, y - 1, 3, 3);
        }
        ctx.globalAlpha = Math.min(1, glow + 0.25 + node.fire * 0.6);
        ctx.fillRect(x, y, 1, 1);
        // A firing dot gets a white-hot core, the only light that is not the bot's color.
        if (node.fire > 0.5) {
          ctx.globalAlpha = node.fire - 0.3;
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(x, y, 1, 1);
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}
