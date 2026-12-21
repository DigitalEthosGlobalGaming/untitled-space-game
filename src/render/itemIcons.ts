/**
 * Item icons drawn procedurally on canvas (no icon assets needed). Used by in-world flyers
 * (as textures) and the holographic inventory (as data URLs). Unknown items get a lettered chip.
 */
import * as THREE from 'three';

const SIZE = 64;
const canvases = new Map<string, HTMLCanvasElement>();
const textures = new Map<string, THREE.Texture>();
const urls = new Map<string, string>();

type Draw = (g: CanvasRenderingContext2D) => void;

function ingot(fill: string, edge: string): Draw {
  return (g) => {
    g.fillStyle = fill;
    g.strokeStyle = edge;
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(14, 42);
    g.lineTo(22, 22);
    g.lineTo(50, 22);
    g.lineTo(54, 42);
    g.closePath();
    g.fill();
    g.stroke();
  };
}

const DRAW: Record<string, Draw> = {
  scrap_plate: (g) => {
    g.fillStyle = '#9aa3ad';
    g.strokeStyle = '#e4ebf2';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(12, 16);
    g.lineTo(50, 12);
    g.lineTo(54, 46);
    g.lineTo(18, 52);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#4b535c';
    for (const [x, y] of [[18, 20], [46, 18], [48, 42], [22, 46]]) {
      g.beginPath();
      g.arc(x, y, 2.5, 0, Math.PI * 2);
      g.fill();
    }
  },
  gear: (g) => {
    g.fillStyle = '#c3cbd3';
    g.translate(32, 32);
    for (let i = 0; i < 8; i++) {
      g.rotate(Math.PI / 4);
      g.fillRect(-5, -26, 10, 12);
    }
    g.beginPath();
    g.arc(0, 0, 17, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#2a3038';
    g.beginPath();
    g.arc(0, 0, 7, 0, Math.PI * 2);
    g.fill();
  },
  wire: (g) => {
    g.strokeStyle = '#e8894a';
    g.lineWidth = 4;
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      g.ellipse(32, 18 + i * 9, 18, 6, 0, 0, Math.PI * 2);
      g.stroke();
    }
  },
  circuit: (g) => {
    g.fillStyle = '#d9b44a';
    for (let i = 0; i < 4; i++) {
      g.fillRect(10, 18 + i * 9, 44, 3);
      g.fillRect(18 + i * 9, 10, 3, 44);
    }
    g.fillStyle = '#1f7a45';
    g.fillRect(16, 16, 32, 32);
    g.fillStyle = '#0c2e1c';
    g.fillRect(24, 24, 16, 16);
  },
  data_core: (g) => {
    const grad = g.createLinearGradient(32, 6, 32, 58);
    grad.addColorStop(0, '#d8ffff');
    grad.addColorStop(1, '#25b6e8');
    g.fillStyle = grad;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(32, 6);
    g.lineTo(52, 30);
    g.lineTo(32, 58);
    g.lineTo(12, 30);
    g.closePath();
    g.fill();
    g.stroke();
  },
  iron: ingot('#8d939a', '#d0d6dc'),
  copper: ingot('#c96f3b', '#f2b48a'),
  gold: ingot('#e2b53c', '#fff0a8'),
  silicon: (g) => {
    g.fillStyle = '#6b5ca8';
    g.strokeStyle = '#c9bdf5';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(32, 32, 20, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 1;
    for (let i = -16; i <= 16; i += 8) {
      g.beginPath();
      g.moveTo(14, 32 + i);
      g.lineTo(50, 32 + i);
      g.stroke();
    }
  },
};

/** Representative colour per item (particles, accents). */
export const ITEM_COLORS: Record<string, string> = {
  scrap_plate: '#b9c2cc',
  gear: '#d5dce3',
  wire: '#e8894a',
  circuit: '#3ad17a',
  data_core: '#6fe6ff',
  iron: '#a8aeb5',
  copper: '#e08a52',
  gold: '#ffd25a',
  silicon: '#a493f0',
};

export function itemIconCanvas(item: string): HTMLCanvasElement {
  let c = canvases.get(item);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const g = c.getContext('2d')!;
  const draw = DRAW[item];
  if (draw) draw(g);
  else {
    g.fillStyle = '#56606b';
    g.beginPath();
    g.arc(32, 32, 22, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 28px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(item.charAt(0).toUpperCase(), 32, 34);
  }
  canvases.set(item, c);
  return c;
}

export function itemIconTexture(item: string): THREE.Texture {
  let t = textures.get(item);
  if (!t) {
    t = new THREE.CanvasTexture(itemIconCanvas(item));
    t.colorSpace = THREE.SRGBColorSpace;
    textures.set(item, t);
  }
  return t;
}

export function itemIconUrl(item: string): string {
  let u = urls.get(item);
  if (!u) {
    u = itemIconCanvas(item).toDataURL();
    urls.set(item, u);
  }
  return u;
}
