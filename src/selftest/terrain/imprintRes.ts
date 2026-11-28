import { ipc, joinPath } from "../../core/ipc";
import { isScenery } from "../../core/types";
import { history } from "../../map/history";
import { openProject, saveProject } from "../../map/project";
import { useEditor } from "../../map/store";
import type { StampShape } from "../../terrain/shapes/shapes";
import { IMPRINT_MAX_SAMPLES } from "../../terrain/shapes/shapes/stamp";
import { terrain } from "../../terrain/terrain";
import { getEngine } from "../../ui/Viewport";
import { log, sleep, waitFor } from "../harness";

/**
 * Focused run ( STUDIO_SELFTEST=<...>/imprintres ): pieces pressed into the ground as a person does, a park ( a copy in
 * the folder ) opened: a piece's Tree box under Terrain ticked and unticked; its widest piece and one about 100 m ( the
 * old cap made those coarse ) pressed: each at the ground's own spacing while within the imprints' samples, how long
 * pressing took; saved ( how much bigger the map's file, how long ), opened again ( the imprints as pressed ).
**/
export async function imprintResSelftest( dir: string ) {
  const fails: string[] = [];
  const check           = ( ok: boolean, what: string ) => { if ( !ok ) fails.push( what ); log( `${ok ? "ok  " : "FAIL"} ${what}` ); };
  try {
    const proj = ( await ipc.findProjects( dir ) )[0]?.dir;
    if ( !proj ) throw new Error( `no project in ${dir}` );
    await openProject( proj );
    const eng = await waitFor( () => getEngine(), "engine", 60000 );
    await sleep( 1000 );
    await waitFor( () => !eng.veil.loading, "the veil", 600000 );
    useEditor.setState( { splash: false } );
    const st  = () => useEditor.getState();
    const own = Math.min( ...terrain.chunks.map( ( c ) => c.spacing ) );
    // ( each piece's footprint seen from above )
    const { Box3 } = await import( "three/webgpu" );
    const sizes: { uid: string; x: number; z: number }[] = [];
    for ( const o of st().customObjects.filter( ( x ) => !isScenery( x ) ) ) {
      const g = eng.customR.objectGroup( o.uid );
      if ( !g?.children.length ) continue;
      const b = new Box3().setFromObject( g );
      sizes.push( { uid: o.uid, x: b.max.x - b.min.x, z: b.max.z - b.min.z } );
    }
    sizes.sort( ( a, b ) => Math.max( b.x, b.z ) - Math.max( a.x, a.z ) );
    const widest  = sizes[0];
    const hundred = sizes.reduce( ( a, b ) => ( Math.abs( Math.max( b.x, b.z ) - 100 ) < Math.abs( Math.max( a.x, a.z ) - 100 ) ? b : a ) );
    log( `the ground's spacing ${own.toFixed( 3 )} m; the widest piece ${widest.x.toFixed( 1 )} × ${widest.z.toFixed( 1 )} m, one about 100 m: ${hundred.x.toFixed( 1 )} × ${hundred.z.toFixed( 1 )} m` );
    const button = ( t: string ) => [...document.querySelectorAll<HTMLButtonElement>( "button" )].find( ( b ) => b.textContent?.trim() === t );
    // ---- a piece's Tree box under Terrain: ticked, a tree; unticked, as it was
    st().setSelection( [{ kind: "custom", uid: hundred.uid }] );
    await sleep( 800 );
    // ( each section a folding group: the group holding the box, its heading )
    const treeBox = () => [...document.querySelectorAll<HTMLLabelElement>( ".props label.check" )].find( ( e ) => e.textContent?.trim() === "Tree" )?.querySelector<HTMLInputElement>( "input" );
    const heading = treeBox()?.closest( "section.bpanel" )?.querySelector( ".ttl" )?.textContent?.trim();
    const piece   = () => st().customObjects.find( ( o ) => o.uid === hundred.uid )!;
    treeBox()?.click();
    await sleep( 500 );
    const marked  = !!piece().tree;
    treeBox()?.click();
    await sleep( 500 );
    check( heading === "Terrain" && marked && !piece().tree, `Tree under ${heading}: ticked a tree ( ${marked} ), unticked not ( ${!piece().tree} )` );
    history.undo();
    history.undo();
    await sleep( 500 );
    // ---- pressed: at the ground's own spacing within the samples allowed
    const pressed: StampShape[] = [];
    for ( const p of [hundred, widest] ) {
      st().setSelection( [{ kind: "custom", uid: p.uid }] );
      await sleep( 800 );
      const before = new Set( st().shapes.map( ( s ) => s.uid ) );
      const t0     = performance.now();
      button( "Press into terrain" )?.click();
      const s      = await waitFor( () => st().shapes.find( ( x ): x is StampShape => x.kind === "stamp" && !before.has( x.uid ) ) ?? null, "the imprint", 60000 ).catch( () => null );
      const took   = performance.now() - t0;
      if ( !s ) {
        check( false, `${p.x.toFixed( 0 )} m piece: no imprint` );
        continue;
      }
      pressed.push( s );
      const fits = ( Math.ceil( ( p.x + 8 ) / own ) + 2 ) * ( Math.ceil( ( p.z + 8 ) / own ) + 2 ) <= IMPRINT_MAX_SAMPLES;
      check( fits ? Math.abs( s.grid.spacing - own ) < 1e-6 : s.grid.w * s.grid.h <= IMPRINT_MAX_SAMPLES, `${p.x.toFixed( 0 )} × ${p.z.toFixed( 0 )} m piece pressed at ${s.grid.spacing.toFixed( 3 )} m ( ${fits ? "the ground's own" : "past the samples allowed"} ), ${s.grid.w} × ${s.grid.h} samples, in ${took.toFixed( 0 )} ms` );
      await sleep( 1500 );
    }
    log( "SNAP pressed" );
    await sleep( 1500 );
    // ---- saved: how much the file grew, how long; opened again
    const size = async () => ( await ipc.readText( joinPath( proj, "project.json" ) ) ).length;
    const s0   = await size();
    const t0   = performance.now();
    await saveProject();
    const tookSave = performance.now() - t0;
    log( `saved in ${tookSave.toFixed( 0 )} ms: project.json ${( s0 / 1e6 ).toFixed( 1 )} -> ${( ( await size() ) / 1e6 ).toFixed( 1 )} MB` );
    await openProject( proj );
    await sleep( 1000 );
    await waitFor( () => !eng.veil.loading, "the veil", 600000 );
    const back = pressed.every( ( p ) => {
      const s = st().shapes.find( ( x ): x is StampShape => x.uid === p.uid && x.kind === "stamp" );
      return !!s && s.grid.w === p.grid.w && s.grid.h === p.grid.h && Math.abs( s.grid.spacing - p.grid.spacing ) < 1e-9 && s.grid.heights.every( ( v, i ) => v === p.grid.heights[i] ) && !!s.grid.dist?.every( ( v, i ) => v === p.grid.dist?.[i] );
    } );
    check( back, `opened again: the imprints as pressed, every sample ( ${back} )` );
    log( fails.length ? `SELFTEST FAILED: ${fails.length} checks — ${fails.join( "; " )}` : "SELFTEST OK" );
  } catch ( err ) {
    log( `SELFTEST FAILED: ${err instanceof Error ? err.stack ?? err.message : err}` );
  }
}
