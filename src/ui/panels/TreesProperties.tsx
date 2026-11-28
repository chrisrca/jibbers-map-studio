// The Trees tool in Properties, as Unity's Paint Trees shows it: the map's trees ( its kinds, how many of each ), one
// picked to paint, more added from the asset browser ( a card clicked while the tool's out ), Mass Place Trees; then
// the brush's settings.

import { ask } from "../../app/ask";
import { useEditor } from "../../map/store";
import type { TreeSettings } from "../../map/treeRules";
import { massPlaceTrees, treeKinds } from "../../viewport/tools/treeBrush";
import { getEngine } from "../Viewport";
import { Panel } from "../widgets/controls";
import { NumSlider } from "../widgets/widgets";

export function TreesProperties() {
  const s     = useEditor( ( st ) => st.trees );
  useEditor( ( st ) => st.objects );
  useEditor( ( st ) => st.customObjects );
  const kinds = treeKinds();
  const set   = ( p: Partial<TreeSettings> ) => useEditor.setState( { trees: { ...useEditor.getState().trees, ...p } } );
  const kind  = kinds.find( ( k ) => k.key === s.kind ) ?? null;
  const check = ( value: boolean, label: string, onChange: ( v: boolean ) => void ) => (
    <>
      <label />
      <label className="check"><input type="checkbox" checked={value} onChange={( e ) => onChange( e.target.checked )} /> {label}</label>
    </>
  );
  const range = ( label: string, r: [number, number], onChange: ( r: [number, number] ) => void ) => (
    <>
      <label>{label}</label>
      <div style={{ display: "grid", gap: 2 }}>
        <NumSlider value={r[0]} min={0.1} max={4} onChange={( v ) => onChange( [Math.min( v, r[1] ), r[1]] )} fmt={( v ) => `${v.toFixed( 2 )} min`} />
        <NumSlider value={r[1]} min={0.1} max={4} onChange={( v ) => onChange( [r[0], Math.max( v, r[0] )] )} fmt={( v ) => `${v.toFixed( 2 )} max`} />
      </div>
    </>
  );
  const massPlace = async () => {
    if ( !kind ) return;
    const a = await ask( { title: `Mass place ${kind.name}`, text: { label: "Number of trees", value: "1000" }, answers: [{ id: "place", label: "Place", primary: true, usesText: true }] } );
    const n = a?.id === "place" ? Math.round( Number( a.text ) ) : 0;
    if ( !( n > 0 ) ) return;
    const st = useEditor.getState();
    try {
      st.setBusy( "Placing trees…" );
      const placed = await massPlaceTrees( kind, Math.min( n, 100000 ), () => getEngine()?.customR.reloadLibrary() );
      st.toast( `Placed ${placed} trees`, "success" );
    } finally {
      st.setBusy( null );
    }
  };
  return (
    <Panel icon="tree" title="Paint Trees">
      <div className="props">
        <div className="section">Trees</div>
        <div className="tree-kinds" style={{ gridColumn: "1 / -1" }}>
          { kinds.map( ( k ) => (
            <button key={k.key} className={`tree-kind ${k.key === s.kind ? "on" : ""}`} onClick={() => set( { kind: k.key } )}>
              <span className="name">{k.name}</span>
              <span className="count">{k.count}</span>
            </button>
          ) ) }
          {kinds.length === 0 && <span className="muted">Click a tree in the asset browser to add it</span>}
        </div>
        <label />
        <button className="btn small" disabled={!kind} onClick={() => void massPlace()}>Mass Place Trees…</button>

        <div className="section">Settings</div>
        <label>Brush Size</label>
        <NumSlider value={s.size} min={1} max={200} log onChange={( size ) => set( { size } )} fmt={( v ) => `${Math.round( v )} m`} />
        <label>Tree Density</label>
        <NumSlider value={s.density} min={0} max={100} onChange={( density ) => set( { density: Math.round( density ) } )} fmt={( v ) => `${Math.round( v )}`} />
        {check( s.randomHeight, "Random Tree Height", ( randomHeight ) => set( { randomHeight } ) )}
        { s.randomHeight
          ? range( "Tree Height", s.heightRange, ( heightRange ) => set( { heightRange } ) )
          : <><label>Tree Height</label><NumSlider value={s.height} min={0.1} max={4} onChange={( height ) => set( { height } )} fmt={( v ) => v.toFixed( 2 )} /></> }
        {check( s.lockWidth, "Lock Width to Height", ( lockWidth ) => set( { lockWidth } ) )}
        { !s.lockWidth && (
          <>
            {check( s.randomWidth, "Random Tree Width", ( randomWidth ) => set( { randomWidth } ) )}
            { s.randomWidth
              ? range( "Tree Width", s.widthRange, ( widthRange ) => set( { widthRange } ) )
              : <><label>Tree Width</label><NumSlider value={s.width} min={0.1} max={4} onChange={( width ) => set( { width } )} fmt={( v ) => v.toFixed( 2 )} /></> }
          </>
        ) }
        {check( s.randomRotation, "Random Tree Rotation", ( randomRotation ) => set( { randomRotation } ) )}
        <label>Color Variation</label>
        <NumSlider value={s.colorVariation} min={0} max={1} onChange={( colorVariation ) => set( { colorVariation } )} fmt={( v ) => v.toFixed( 2 )} />
      </div>
    </Panel>
  );
}
