import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MousePointer2, Hand, Brush, Eraser, Type, Square, Circle, Crop, ImagePlus, Layers3, Sparkles, Undo2, Redo2, Download, Upload, Plus, Eye, EyeOff, Trash2, ZoomIn, ZoomOut, PanelLeft, Shapes, Palette, Settings2, ChevronDown, Copy, Lock, Unlock, ArrowUp, ArrowDown, X } from 'lucide-react';
import './studio.css';

type Tool = 'move' | 'hand' | 'brush' | 'erase' | 'text' | 'rectangle' | 'ellipse' | 'crop';
type Tab = 'Layers' | 'Properties' | 'Adjustments';
type Point = { x: number; y: number };
type Layer = { id: number; name: string; image: HTMLCanvasElement; visible: boolean; locked: boolean; opacity: number; x: number; y: number; brightness: number; contrast: number; saturation: number; blank: boolean };
type DocumentState = { name: string; width: number; height: number; selected: number; layers: Layer[] };
type Drag = { id: number; tool: Tool; start: Point; last: Point; client: Point; scroll: Point; layerId: number; moved: boolean };
const MAX_LAYERS = 30;
const MAX_DOCUMENT_PIXELS = 24_000_000;
const MAX_HISTORY_PIXELS = 48_000_000;
const MAX_FILE_BYTES = 40 * 1024 * 1024;
const validDimensions = (w: number, h: number) => Number.isInteger(w) && Number.isInteger(h) && w >= 1 && h >= 1 && w <= 4096 && h <= 4096 && w * h <= 8_000_000;
const makeCanvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const cloneCanvas = (src: HTMLCanvasElement) => { const c = makeCanvas(src.width, src.height); c.getContext('2d')!.drawImage(src, 0, 0); return c; };
const neutral = { brightness: 100, contrast: 100, saturation: 100 };
const defaultLayer = (id: number, name: string, image: HTMLCanvasElement, blank = true): Layer => ({ id, name, image, visible: true, locked: false, opacity: 100, x: 0, y: 0, blank, ...neutral });
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const sanitizedName = (s: string, fallback: string) => s.replace(/[^a-z0-9-_ ]/gi, '').trim().slice(0, 100) || fallback;

// Snapshots retain immutable layer surfaces; pixel edits create a new surface first.
// Bound the distinct retained surfaces, not the number of references to them.
const pixelCost = (docs: DocumentState[]) => {
  const surfaces = new Set(docs.flatMap(d => d.layers.map(l => l.image)));
  return [...surfaces].reduce((sum, c) => sum + c.width * c.height, 0);
};
const adjustedSurface = (l: Layer) => {
  const c = cloneCanvas(l.image), ctx = c.getContext('2d')!, pixels = ctx.getImageData(0, 0, c.width, c.height);
  const b = l.brightness / 100, k = l.contrast / 100, s = l.saturation / 100;
  for (let i = 0; i < pixels.data.length; i += 4) {
    const r = clamp((pixels.data[i] * b - 127.5) * k + 127.5, 0, 255);
    const g = clamp((pixels.data[i + 1] * b - 127.5) * k + 127.5, 0, 255);
    const bl = clamp((pixels.data[i + 2] * b - 127.5) * k + 127.5, 0, 255);
    const gray = .213 * r + .715 * g + .072 * bl;
    pixels.data[i] = gray + s * (r - gray); pixels.data[i + 1] = gray + s * (g - gray); pixels.data[i + 2] = gray + s * (bl - gray);
  }
  ctx.putImageData(pixels, 0, 0); return c;
};
function paintDocument(c: HTMLCanvasElement, doc: DocumentState) {
  if (c.width !== doc.width) c.width = doc.width;
  if (c.height !== doc.height) c.height = doc.height;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  for (const l of doc.layers) {
    if (!l.visible) continue;
    ctx.save(); ctx.globalAlpha = l.opacity / 100;
    const adjusted = l.brightness !== 100 || l.contrast !== 100 || l.saturation !== 100;
    if (adjusted && typeof ctx.filter === 'string') {
      ctx.filter = `brightness(${l.brightness}%) contrast(${l.contrast}%) saturate(${l.saturation}%)`;
      ctx.drawImage(l.image, l.x, l.y);
    } else ctx.drawImage(adjusted ? adjustedSurface(l) : l.image, l.x, l.y);
    ctx.restore();
  }
}
const loadImage = async (src: string) => { const img = new Image(); img.src = src; await img.decode(); return img; };
const supportedRaster = async (f: File) => {
  const b = new Uint8Array(await f.slice(0, 12).arrayBuffer());
  return [137,80,78,71,13,10,26,10].every((v,i) => b[i] === v) || (b[0] === 255 && b[1] === 216 && b[2] === 255) || (String.fromCharCode(...b.slice(0,4)) === 'RIFF' && String.fromCharCode(...b.slice(8,12)) === 'WEBP');
};
const pngDimensions = (b: Uint8Array) => {
  if(b.length<24||![137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v)||String.fromCharCode(...b.slice(12,16))!=='IHDR')return null;
  const view=new DataView(b.buffer,b.byteOffset,b.byteLength);
  return {width:view.getUint32(16),height:view.getUint32(20)};
};
const download = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
function Studio() {
  const canvas = useRef<HTMLCanvasElement>(null), space = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null), projectFile = useRef<HTMLInputElement>(null);
  const [doc, setDoc] = useState<DocumentState>(() => ({ name: 'Untitled project', width: 1100, height: 760, selected: 1, layers: [defaultLayer(1, 'Background', makeCanvas(1100, 760))] }));
  const docRef = useRef(doc), history = useRef<DocumentState[]>([]), future = useRef<DocumentState[]>([]), nextId = useRef(2), drag = useRef<Drag | null>(null), busyRef = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  const [tool,setTool] = useState<Tool>('move'), [tab,setTab] = useState<Tab>('Layers'), [zoom,setZoom] = useState(100), [brushSize,setBrushSize] = useState(12), [color,setColor] = useState('#8c65ef'), [format,setFormat] = useState('png'), [exportOpen,setExportOpen] = useState(false), [toast,setToast] = useState(''), [search,setSearch] = useState(''), [drawer,setDrawer] = useState<'left'|'right'|null>(null), [dirty,setDirty] = useState(false), [busy,setBusy] = useState(false), [box,setBox] = useState<{start:Point;end:Point}|null>(null);
  const notify = (message:string) => { clearTimeout(toastTimer.current); setToast(message); toastTimer.current = setTimeout(() => setToast(''), 3400); };
  const apply = (next: DocumentState) => { docRef.current = next; setDoc(next); if (canvas.current) paintDocument(canvas.current, next); };
  const trimHistory = (stack: DocumentState[], current: DocumentState) => {
    while (stack.length && (stack.length > 25 || pixelCost([...stack, ...future.current, current]) > MAX_HISTORY_PIXELS)) stack.shift();
  };
  const commit = (next: DocumentState) => {
    const old = docRef.current; if (old === next) return;
    future.current = []; history.current.push(old);
    trimHistory(history.current, next); apply(next); setDirty(true);
  };
  const undo = () => {
    if (busyRef.current || drag.current) return;
    const prev = history.current.pop(); if (!prev) return;
    future.current.push(docRef.current); apply(prev); setDirty(true);
  };
  const redo = () => {
    if (busyRef.current || drag.current) return;
    const next = future.current.pop(); if (!next) return;
    history.current.push(docRef.current); trimHistory(history.current, next); apply(next); setDirty(true);
  };
  useEffect(() => { if (canvas.current) paintDocument(canvas.current, docRef.current); return () => clearTimeout(toastTimer.current); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable))) return;
      if (e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  });
  const active = doc.layers.find(l => l.id === doc.selected);
  const select = (id: number) => apply({ ...docRef.current, selected: id });
  const layerPatch = (id: number, patch: Partial<Layer>, requireUnlocked = true, transient = false) => {
    const d = docRef.current, l = d.layers.find(x => x.id === id);
    if (!l || (requireUnlocked && l.locked)) return;
    const next = { ...d, layers: d.layers.map(x => x.id === id ? { ...x, ...patch } : x) };
    transient ? apply(next) : commit(next);
  };
  const canAdd = (d = docRef.current) => d.layers.length < MAX_LAYERS && pixelCost([d]) + d.width * d.height <= MAX_DOCUMENT_PIXELS;
  const openPanel = (which: Tab) => { setTab(which); setDrawer('right'); };
  const addLayer = (name = 'New layer', image?: HTMLCanvasElement) => {
    const d = docRef.current; if (!canAdd(d)) { notify('Layer or memory limit reached. Delete a layer first.'); return; }
    const l = defaultLayer(nextId.current++, name.slice(0, 200), image || makeCanvas(d.width, d.height), !image);
    commit({ ...d, layers: [...d.layers, l], selected: l.id }); setTab('Layers');
  };
  const importFile = async (f: File) => {
    if (busyRef.current) return;
    if (!canAdd()) { notify('Layer or memory limit reached. Delete a layer first.'); return; }
    if (f.size > MAX_FILE_BYTES) { notify('Choose an image under 40 MB'); return; }
    busyRef.current = true; setBusy(true); let url = '';
    try {
      if (!(await supportedRaster(f))) throw Error('Choose a PNG, JPEG or WebP image');
      const header=pngDimensions(new Uint8Array(await f.slice(0,24).arrayBuffer()));
      if(header&&(!header.width||!header.height||header.width*header.height>32_000_000))throw Error('Image exceeds the 32 megapixel import limit');
      url = URL.createObjectURL(f);
      const img = await loadImage(url);
      if (img.naturalWidth * img.naturalHeight > 32_000_000 || !img.naturalWidth || !img.naturalHeight) throw Error('Image exceeds the 32 megapixel import limit');
      const d = docRef.current, layer = makeCanvas(d.width, d.height), ctx = layer.getContext('2d')!;
      const scale = Math.min(d.width / img.naturalWidth, d.height / img.naturalHeight);
      const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
      ctx.drawImage(img, (d.width-w)/2, (d.height-h)/2, w, h);
      addLayer(f.name, layer); setDrawer(null); notify('Image added as a layer');
    } catch (e) { notify(e instanceof Error ? e.message : 'Unable to open image'); }
    finally { if (url) URL.revokeObjectURL(url); busyRef.current = false; setBusy(false); }
  };
  const saveProject = () => {
    if (busyRef.current) return;
    try {
      const d = docRef.current;
      const data = {version:1,name:d.name,width:d.width,height:d.height,selected:d.selected,layers:d.layers.map(({image,...l}) => ({...l,pixels:image.toDataURL('image/png')}))};
      const blob = new Blob([JSON.stringify(data)], {type:'application/json'});
      if (blob.size > MAX_FILE_BYTES) { notify('Project exceeds the 40 MB file limit. Reduce its layers first.'); return; }
      download(blob, sanitizedName(d.name, 'PhotoSoap-project') + '.photosoap.json'); setDirty(false); notify('Editable project saved');
    } catch { notify('Could not save project. Try reducing its layers.'); }
  };
  const openProject = async (f: File) => {
    if (busyRef.current || drag.current) return;
    if (f.size > MAX_FILE_BYTES) { notify('Project exceeds the 40 MB file limit'); return; }
    busyRef.current = true; setBusy(true);
    try {
      const data = JSON.parse(await f.text());
      if (data?.version !== 1 || !validDimensions(data.width,data.height) || !Array.isArray(data.layers) || !data.layers.length || data.layers.length > MAX_LAYERS || data.width * data.height * data.layers.length > MAX_DOCUMENT_PIXELS) throw Error('Unsupported project');
      const loaded: Layer[] = [];
      const idMap = new Map<number, number>();
      const prop = (value: unknown, fallback: number, lo: number, hi: number) => {
        if (value === undefined) return fallback;
        if (typeof value !== 'number' || !Number.isFinite(value) || value < lo || value > hi) throw Error('Invalid layer property');
        return value;
      };
      // Decode sequentially and validate dimensions before replacing anything visible.
      for (const [i,l] of data.layers.entries()) {
        if (!l || typeof l.pixels !== 'string' || !/^data:image\/png;base64,/.test(l.pixels) || (l.visible !== undefined && typeof l.visible !== 'boolean') || (l.locked !== undefined && typeof l.locked !== 'boolean')) throw Error('Invalid layer');
        const header=pngDimensions(Uint8Array.from(atob(l.pixels.slice('data:image/png;base64,'.length,'data:image/png;base64,'.length+32)),ch=>ch.charCodeAt(0)));
        if(!header||header.width!==data.width||header.height!==data.height)throw Error('Layer dimensions do not match project');
        const img = await loadImage(l.pixels);
        if (img.naturalWidth !== data.width || img.naturalHeight !== data.height) throw Error('Layer dimensions do not match project');
        const surface = makeCanvas(data.width,data.height); surface.getContext('2d')!.drawImage(img,0,0);
        const id = i+1;
        if (typeof l.id === 'number') { if (idMap.has(l.id)) throw Error('Duplicate layer ID'); idMap.set(l.id,id); }
        loaded.push({ ...defaultLayer(id, typeof l.name === 'string' ? l.name.slice(0,200) : 'Layer',surface,l.blank===true),
          visible:l.visible!==false,locked:l.locked===true,opacity:prop(l.opacity,100,0,100),
          x:prop(l.x,0,-data.width*2,data.width*2),y:prop(l.y,0,-data.height*2,data.height*2),
          brightness:prop(l.brightness,100,0,200),contrast:prop(l.contrast,100,0,200),saturation:prop(l.saturation,100,0,200) });
      }
      const next = { name:typeof data.name==='string'?data.name.slice(0,200):'Untitled project',width:data.width,height:data.height,selected:idMap.get(data.selected)??loaded[loaded.length-1].id,layers:loaded };
      history.current=[]; future.current=[]; nextId.current=loaded.length+1; apply(next); setDirty(false); setDrawer(null); notify('Editable project opened');
    } catch { notify('Could not open PhotoSoap project. Current work was kept.'); }
    finally { busyRef.current=false; setBusy(false); }
  };
  const position = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const c=canvas.current!,r=c.getBoundingClientRect();
    return {x:clamp((e.clientX-r.left)*c.width/r.width,0,c.width),y:clamp((e.clientY-r.top)*c.height/r.height,0,c.height)};
  };
  const writable = (id: number) => docRef.current.layers.find(l => l.id===id && !l.locked && l.visible);
  const startPixels = (id: number) => {
    const l=writable(id); if(!l)return;
    const copy=cloneCanvas(l.image); layerPatch(id,{image:copy,blank:false}); return copy;
  };
  const stroke = (id:number,a:Point,b:Point,erase:boolean) => {
    const l=writable(id); if(!l)return;
    const ctx=l.image.getContext('2d')!;ctx.save();ctx.lineCap='round';ctx.lineJoin='round';ctx.lineWidth=brushSize;ctx.strokeStyle=color;
    if(erase)ctx.globalCompositeOperation='destination-out';
    ctx.beginPath();ctx.moveTo(a.x-l.x,a.y-l.y);ctx.lineTo(b.x-l.x,b.y-l.y);ctx.stroke();ctx.restore();
    if(canvas.current)paintDocument(canvas.current,docRef.current);
  };
  const down = (e:React.PointerEvent<HTMLCanvasElement>) => {
    if (busyRef.current || drag.current || (e.pointerType==='mouse' && e.button!==0))return;
    const p=position(e),id=docRef.current.selected,l=writable(id);
    if (!['hand','crop'].includes(tool) && !l) { notify('Select a visible, unlocked layer'); return; }
    if (tool==='text') {
      const value=window.prompt('Enter text');
      if(value?.trim() && l && startPixels(id)) {
        const target=writable(id)!,ctx=target.image.getContext('2d')!;
        ctx.fillStyle=color;ctx.font='bold 56px Manrope, sans-serif';ctx.fillText(value.slice(0,500),p.x-l.x,p.y-l.y);if(canvas.current)paintDocument(canvas.current,docRef.current);
      } return;
    }
    drag.current={id:e.pointerId,tool,start:p,last:p,client:{x:e.clientX,y:e.clientY},scroll:{x:space.current?.scrollLeft||0,y:space.current?.scrollTop||0},layerId:id,moved:false};
    e.currentTarget.setPointerCapture(e.pointerId);
    if(tool==='brush'||tool==='erase'){startPixels(id);stroke(id,p,{x:p.x+.1,y:p.y+.1},tool==='erase');}
    else if(['crop','rectangle','ellipse'].includes(tool))setBox({start:p,end:p});
  };
  const move = (e:React.PointerEvent<HTMLCanvasElement>) => {
    const g=drag.current;if(!g||g.id!==e.pointerId)return;const p=position(e);
    if(g.tool==='brush'||g.tool==='erase')stroke(g.layerId,g.last,p,g.tool==='erase');
    else if(g.tool==='move'){
      const l=writable(g.layerId),dx=p.x-g.last.x,dy=p.y-g.last.y;
      if(l&&Math.abs(dx)+Math.abs(dy)>0){layerPatch(l.id,{x:clamp(l.x+dx,-docRef.current.width*2,docRef.current.width*2),y:clamp(l.y+dy,-docRef.current.height*2,docRef.current.height*2)},true,g.moved);g.moved=true;}
    }else if(g.tool==='hand'&&space.current){space.current.scrollLeft=g.scroll.x+g.client.x-e.clientX;space.current.scrollTop=g.scroll.y+g.client.y-e.clientY;}
    else if(['crop','rectangle','ellipse'].includes(g.tool))setBox({start:g.start,end:p});
    g.last=p;
  };
  const finish = (e:React.PointerEvent<HTMLCanvasElement>,cancel=false) => {
    const g=drag.current;if(!g||g.id!==e.pointerId)return;drag.current=null;setBox(null);
    if(cancel)return;
    const p=position(e),x=Math.floor(Math.min(g.start.x,p.x)),y=Math.floor(Math.min(g.start.y,p.y)),w=Math.ceil(Math.max(g.start.x,p.x))-x,h=Math.ceil(Math.max(g.start.y,p.y))-y;
    if(w<2||h<2)return;
    if(g.tool==='crop'){
      if(!window.confirm(`Crop the document to ${w} × ${h} pixels? Undo can restore the original.`))return;
      const d=docRef.current;
      if(d.layers.some(l=>l.locked)){notify('Unlock layers before cropping the document');return;}
      const cropped=d.layers.map(l=>{const c=makeCanvas(w,h);c.getContext('2d')!.drawImage(l.image,l.x-x,l.y-y);return {...l,image:c,x:0,y:0};});
      commit({...d,width:w,height:h,layers:cropped});return;
    }
    if(!['rectangle','ellipse'].includes(g.tool)||!startPixels(g.layerId))return;
    const l=writable(g.layerId)!,ctx=l.image.getContext('2d')!;
    ctx.strokeStyle=color;ctx.lineWidth=Math.max(2,brushSize/3);ctx.beginPath();
    if(g.tool==='rectangle')ctx.strokeRect(x-l.x,y-l.y,w,h);
    else{ctx.ellipse(x+w/2-l.x,y+h/2-l.y,w/2,h/2,0,0,Math.PI*2);ctx.stroke();}
    if(canvas.current)paintDocument(canvas.current,docRef.current);
  };
  const exportImage = () => {
    const c=canvas.current;if(!c||busyRef.current)return;
    paintDocument(c,docRef.current);
    const mime=format==='jpeg'?'image/jpeg':format==='webp'?'image/webp':'image/png';
    const ext=format==='jpeg'?'jpg':format;
    c.toBlob(blob=>{
      if(!blob||blob.type!==mime){notify('This browser cannot export the selected format. Choose PNG instead.');return;}
      download(blob,sanitizedName(docRef.current.name,'PhotoSoap-design')+'.'+ext);setExportOpen(false);notify('Image exported');
    },mime,.92);
  };
  const duplicate = () => {
    const d=docRef.current,l=d.layers.find(x=>x.id===d.selected);if(!l)return;
    if(!canAdd(d)){notify('Layer or memory limit reached.');return;}
    const copy={...l,id:nextId.current++,name:(l.name+' copy').slice(0,200),image:cloneCanvas(l.image),locked:false};
    commit({...d,layers:[...d.layers,copy],selected:copy.id});
  };
  const remove = () => {
    const d=docRef.current,l=d.layers.find(x=>x.id===d.selected);if(d.layers.length<=1||!l||l.locked)return;
    const next=d.layers.filter(x=>x.id!==l.id);commit({...d,layers:next,selected:next[next.length-1].id});
  };
  const reorder = (direction:number) => {
    const d=docRef.current,i=d.layers.findIndex(x=>x.id===d.selected),j=i+direction;if(i<0||j<0||j>=d.layers.length||d.layers[i].locked)return;
    const next=[...d.layers];[next[i],next[j]]=[next[j],next[i]];commit({...d,layers:next});
  };
  const rail: [Tool,React.ReactNode,string][]=[['move',<MousePointer2/>,'Move'],['hand',<Hand/>,'Pan'],['brush',<Brush/>,'Brush'],['erase',<Eraser/>,'Eraser'],['text',<Type/>,'Text'],['rectangle',<Square/>,'Rectangle'],['ellipse',<Circle/>,'Ellipse'],['crop',<Crop/>,'Crop']];
  const quick=['Upload image','Add text','Shapes & graphics','Canvas presets','Background colors','Image adjustments','AI tools'].filter(x=>x.toLowerCase().includes(search.toLowerCase()));
  const zoomW=Math.round(650*zoom/100);
  return <div className="app">
    <header className="topbar"><div className="brand"><span className="brand-mark">✦</span>Photo<span>Soap</span></div><div className="top-divider"/>
      <nav className="top-menu">{['File','Edit','Image','Layer','Select','Filter','View'].map(m=><button className="menu-btn" key={m} disabled={busy} onClick={()=>{if(m==='File')setExportOpen(true);else if(m==='Edit')undo();else if(m==='Layer')addLayer();else if(m==='Image')file.current?.click();else if(m==='Select')setTool('move');else if(m==='View')setZoom(100);else openPanel('Adjustments');}}>{m}</button>)}</nav><div className="top-spacer"/>
      <div className="top-tools">
      <button className="top-action" disabled={busy} onClick={()=>file.current?.click()}><Upload size={15}/> Image</button><button className="top-action" disabled={busy} onClick={()=>projectFile.current?.click()}>Open project</button><button className="top-action" disabled={busy} onClick={saveProject}>Save project</button><button className="top-action" aria-label="Undo" disabled={busy||!history.current.length} onClick={undo}><Undo2 size={15}/></button><button className="top-action" aria-label="Redo" disabled={busy||!future.current.length} onClick={redo}><Redo2 size={15}/></button>
      </div><button className="top-action primary" disabled={busy} onClick={()=>setExportOpen(true)}><Download size={15}/> Export <ChevronDown size={13}/></button>
    </header>
    <div className="workspace">
      <nav className="toolrail" aria-label="Editing tools">{rail.map(([id,icon,label])=><button key={id} title={label} aria-label={label} aria-pressed={tool===id} className={'tool '+(tool===id?'selected':'')} disabled={busy} onClick={()=>setTool(id)}>{icon}</button>)}<div className="rail-spacer"/>
        <button className="tool" title="Design assets" aria-label="Design assets" onClick={()=>setDrawer(d=>d==='left'?null:'left')}><PanelLeft/></button>
        <button className="tool mobile-panel-control" title="Layers panel" aria-label="Layers panel" onClick={()=>openPanel('Layers')}><Layers3/></button>
        <button className="tool" title="Adjustments" aria-label="Open adjustments panel" onClick={()=>openPanel('Adjustments')}><Settings2/></button>
      </nav>
      <aside className={'library '+(drawer==='left'?'mobile-open':'')}><div className="library-header"><button className="mobile-close pill" aria-label="Close assets panel" onClick={()=>setDrawer(null)}><X size={18}/></button><div className="eyebrow">CREATIVE WORKSPACE</div><h2>Design assets</h2><input className="search" aria-label="Search tools and assets" placeholder="⌕  Search tools & assets" value={search} onChange={e=>setSearch(e.target.value)}/></div>
      <div className="library-body"><div className="category">Quick actions <small>TOOLS</small></div>{quick.map(label=><button className="asset-card" key={label} disabled={busy} onClick={()=>{if(label==='Upload image')file.current?.click();else if(label==='Add text'){setTool('text');setDrawer(null);}else if(label==='Shapes & graphics'){setTool('rectangle');setDrawer(null);}else if(label==='Image adjustments')openPanel('Adjustments');else if(label==='Background colors')openPanel('Properties');else if(label==='AI tools')notify('AI features require service integration');else notify('Canvas size can be changed with Crop. Presets are planned.');}}><span className="asset-preview">{label==='Upload image'?<ImagePlus/>:label==='Add text'?<Type/>:label==='AI tools'?<Sparkles/>:label==='Shapes & graphics'?<Shapes/>:<Palette/>}</span><span><strong>{label}</strong><small>{label==='Upload image'?'JPG, PNG, WebP':label==='AI tools'?'Coming soon · integration required':'Add to your project'}</small></span></button>)}
      <div className="hint"><Sparkles size={15}/> <strong>Creative tip</strong><br/>Open a photo, choose Brush or Shapes, and edit directly on your canvas.</div><div className="category">Classic workspace <small>FULL TOOLS</small></div><a className="asset-card" href="/legacy-editor.html"><span className="asset-preview"><Layers3/></span><span><strong>Advanced legacy editor</strong><small>All existing editing tools</small></span></a></div></aside>
      <section className="center"><div className="docbar"><span className="document-tab"><span className="purple-dot"/><input aria-label="Project name" value={doc.name} maxLength={200} disabled={busy} onChange={e=>{apply({...docRef.current,name:e.target.value});setDirty(true);}} style={{width:150,background:'none',border:0,color:'inherit',outline:'none'}}/></span><span className="doc-status">{dirty?'● Unsaved changes':'● No unsaved changes'}</span></div>
        <div className="canvas-controls"><strong>{tool[0].toUpperCase()+tool.slice(1)} tool</strong><span style={{color:'#52627e'}}>│</span><span>Color</span><input aria-label="Brush color" type="color" value={color} onChange={e=>setColor(e.target.value)} style={{width:28,height:28,border:0,background:'transparent'}}/><span>Size</span><input aria-label="Brush size" type="range" min="2" max="90" value={brushSize} onChange={e=>setBrushSize(+e.target.value)} style={{width:100,accentColor:'#9776f3'}}/><span>{brushSize}px</span><div style={{flex:1}}/><button className="pill" aria-label="Zoom out" onClick={()=>setZoom(z=>Math.max(40,z-10))}><ZoomOut size={14}/></button><span>{zoom}%</span><button className="pill" aria-label="Zoom in" onClick={()=>setZoom(z=>Math.min(200,z+10))}><ZoomIn size={14}/></button></div>
        <div className="canvas-space" ref={space} onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}} onDrop={e=>{e.preventDefault();const f=e.dataTransfer.files[0];if(f)void importFile(f);}}>
        <div className="artboard-wrap" style={{width:zoom>100?zoomW:`min(${zoomW}px, 100%)`,maxWidth:zoom>100?'none':'100%'}}><canvas ref={canvas} aria-label="Editing canvas" className="artboard" style={{width:'100%',height:'auto',cursor:tool==='hand'?'grab':tool==='move'?'move':'crosshair'}} onPointerDown={down} onPointerMove={move} onPointerUp={e=>finish(e)} onPointerCancel={e=>finish(e,true)} onLostPointerCapture={e=>finish(e,true)}/>
        {doc.layers.every(l=>l.blank)&&<div className="empty-overlay"><div className="empty-inner"><ImagePlus size={27} style={{marginBottom:8}}/><strong>Your canvas is ready</strong><small>Open an image or start creating</small></div></div>}
        {box&&<div className="drag-box" aria-hidden="true" style={{left:Math.min(box.start.x,box.end.x)/doc.width*100+'%',top:Math.min(box.start.y,box.end.y)/doc.height*100+'%',width:Math.abs(box.start.x-box.end.x)/doc.width*100+'%',height:Math.abs(box.start.y-box.end.y)/doc.height*100+'%',borderStyle:tool==='crop'?'dashed':'solid'}}/>}
        </div></div><div className="bottom"><span>◈ PhotoSoap Studio　·　{doc.width} × {doc.height} px</span><span>{doc.layers.length} layer{doc.layers.length===1?'':'s'}　·　{zoom}%　·　RGB</span></div>
      </section>
      <aside className={'right '+(drawer==='right'?'mobile-open':'')}><div className="right-tabs">{(['Layers','Properties','Adjustments'] as Tab[]).map(t=><button className={tab===t?'active':''} aria-pressed={tab===t} key={t} onClick={()=>setTab(t)}>{t}</button>)}<button className="mobile-close" aria-label="Close editing panel" onClick={()=>setDrawer(null)}><X size={18}/></button></div>
      <div className="right-body">{tab==='Layers'?<><div className="section-heading">Layers <small>{doc.layers.length} TOTAL</small></div>{[...doc.layers].reverse().map(l=><div className="layer-row" key={l.id} style={{borderColor:doc.selected===l.id?'#8d79f7':'#33425c'}}><button className="layer-select" aria-pressed={doc.selected===l.id} onClick={()=>select(l.id)}><span className="layer-thumb"><Layers3 size={17}/></span><span className="layer-meta"><strong>{l.name}</strong><small>{l.visible?'Visible':'Hidden'} · {l.opacity}%{l.locked?' · Locked':''}</small></span></button><button className="layer-toggle" aria-label={(l.visible?'Hide ':'Show ')+l.name} disabled={busy} onClick={()=>layerPatch(l.id,{visible:!l.visible},false)}>{l.visible?<Eye size={15}/>:<EyeOff size={15}/>}</button><button className="layer-toggle" aria-label={(l.locked?'Unlock ':'Lock ')+l.name} disabled={busy} onClick={()=>layerPatch(l.id,{locked:!l.locked},false)}>{l.locked?<Lock size={15}/>:<Unlock size={15}/>}</button></div>)}
      <button className="add-layer" disabled={busy||!canAdd(doc)} onClick={()=>addLayer()}><Plus size={13}/> Add new layer</button><div className="section-line"/><div className="section-heading">Layer actions</div><div className="control-row"><button disabled={busy||!active||!canAdd(doc)} onClick={duplicate}><Copy size={13}/> Duplicate</button><button disabled={busy||!active||active.locked||doc.layers.length<=1} onClick={remove}><Trash2 size={13}/> Delete</button></div><div className="control-row reorder-row"><button disabled={busy||!active||active.locked||doc.layers[doc.layers.length-1]?.id===active.id} onClick={()=>reorder(1)}><ArrowUp size={13}/> Up</button><button disabled={busy||!active||active.locked||doc.layers[0]?.id===active.id} onClick={()=>reorder(-1)}><ArrowDown size={13}/> Down</button></div></>
      :tab==='Properties'?<><div className="section-heading">Layer properties</div><label className="field-label" htmlFor="layer-name">Layer name</label><input id="layer-name" className="search" value={active?.name||''} maxLength={200} disabled={busy||!active||active.locked} onChange={e=>active&&layerPatch(active.id,{name:e.target.value})}/><label className="field-label" htmlFor="opacity">Opacity <span>{active?.opacity??100}%</span></label><input id="opacity" className="slider" type="range" min="0" max="100" value={active?.opacity??100} disabled={busy||!active||active.locked} onChange={e=>active&&layerPatch(active.id,{opacity:+e.target.value})}/><div className="section-line"/><div className="section-heading">Canvas</div><div className="field-label">Dimensions <span>{doc.width} × {doc.height}</span></div><div className="field-label">Background <span>White</span></div><button className="add-layer" disabled={busy} onClick={()=>file.current?.click()}><ImagePlus size={14}/> Add image</button></>
      :<><div className="section-heading">Photo adjustments</div>{(['brightness','contrast','saturation'] as const).map(key=><React.Fragment key={key}><label htmlFor={key} className="field-label">{key[0].toUpperCase()+key.slice(1)}<span>{active?.[key]??100}%</span></label><input id={key} className="slider" type="range" min="0" max="200" value={active?.[key]??100} disabled={busy||!active||active.locked} onChange={e=>active&&layerPatch(active.id,{[key]:+e.target.value})}/></React.Fragment>)}<button className="add-layer" disabled={busy||!active||active.locked} onClick={()=>active&&layerPatch(active.id,neutral)}>Reset adjustments</button><p className="hint">Adjustments affect the selected layer, remain editable in saved projects, and appear in image exports.</p></>}
      </div></aside>
    </div>
    <input ref={projectFile} type="file" accept=".json,.photosoap.json,application/json" hidden disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void openProject(f);}}/><input ref={file} type="file" accept="image/*" hidden disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void importFile(f);}}/>
    {exportOpen&&<div className="modal-backdrop" onClick={()=>setExportOpen(false)}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="export-title" onClick={e=>e.stopPropagation()}><h2 id="export-title">Export your design</h2><p>Download your artwork at its current {doc.width} × {doc.height} resolution.</p><label className="field-label" htmlFor="export-format">File format</label><select id="export-format" value={format} onChange={e=>setFormat(e.target.value)}><option value="png">PNG · Lossless</option><option value="jpeg">JPG · High quality</option><option value="webp">WebP · Smaller file</option></select><div className="modal-actions"><button onClick={()=>setExportOpen(false)}>Cancel</button><button className="confirm" onClick={exportImage}>Download image</button></div></div></div>}
    {toast&&<div className="toast" role="status">{toast}</div>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<Studio/>);
