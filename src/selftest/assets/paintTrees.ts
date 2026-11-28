import { toThree, type V3 } from "../../core/coords";
import { ipc, joinPath } from "../../core/ipc";
import { newEmptyProject } from "../../map/project/sessions";
import { useEditor } from "../../map/store";
import { objectIsTree, pieceIsTree } from "../../map/treeRules";
import { terrain } from "../../terrain/terrain";
import { getEngine } from "../../ui/Viewport";
import { log, realInput, sleep, waitFor } from "../harness";

/**
 * Focused run ( STUDIO_SELFTEST=<...>/painttrees ): trees as Unity's terrain has them, as a person uses it on a new map.
 * Terrain Mode's Paint Trees; Tree Spruce clicked in the asset browser ( added, picked ); the brush dragged ( trees,
 * upright ); Shift-dragged ( some taken away ); Mass Place Trees; a spruce placed by hand on a slope ( a tree, upright )
 * and one tilted ( upright again ); the Outliner ( one row for the kind, none for each tree ); saved and exported
 * ( every tree in its chunk's tree prototypes, none an object ); opened again.
**/
export async function paintTreesSelftest( dir: string ) {
  const fails: string[] = [];
  const check           = ( ok: boolean, what: string ) => { if ( !ok ) fails.push( what ); log( `${ok ? "ok  " : "FAIL"} ${what}` ); };
  try {
    const proj = joinPath( dir, `trees-${Date.now()}.jbrproj` );
    await newEmptyProject( proj, "Trees" );
    const eng = await waitFor( () => getEngine(), "engine", 60000 );
    await eng.ready;
    useEditor.setState( { splash: false } );
    await waitFor( () => ( terrain.chunks.length ? true : null ), "the ground", 60000 );
    await waitFor( () => !eng.veil.loading, "the veil", 120000 );
    await sleep( 1000 );
    const st     = () => useEditor.getState();
    const g      = ( x: number, z: number ) => terrain.heightAt( x, z );
    const trees  = () => [...st().objects.filter( objectIsTree ), ...st().customObjects.filter( pieceIsTree )];
    const upright = () => trees().every( ( t ) => {
      const r = "id" in t ? t.rotation : [t.rotation.x, t.rotation.y, t.rotation.z];
      const s = "id" in t ? t.scale : [t.scale.x, t.scale.y, t.scale.z];
      const z = ( a: number ) => { const m = ( ( a % 360 ) + 360 ) % 360; return m < 1e-3 || m > 360 - 1e-3; };
      return z( r[0] ) && z( r[2] ) && Math.abs( s[0] - s[2] ) < 1e-4 && !!t.tree;
    } );
    eng.nav.lookAtUnity( [0, g( 0, 0 ) + 90, -110], [0, g( 0, 0 ), 0] );
    await sleep( 800 );
    const io  = realInput( eng, () => "trees" );
    const scr = ( p: V3 ) => eng.screenOf( toThree( p ) ).slice( 0, 2 ) as [number, number];
    // ---- Terrain Mode, Paint Trees
    st().setTool( "trail" );
    await sleep( 300 );
    document.querySelector<HTMLButtonElement>( '.tool-column button[title="Paint Trees"]' )?.click();
    await sleep( 400 );
    check( st().tool === "trees" && !!document.querySelector( ".props-body .tree-kinds" ), `Paint Trees from Terrain Mode's toolbar, its settings in Properties ( ${st().tool} )` );
    // ---- Tree Spruce clicked in the asset browser
    const search = document.querySelector<HTMLInputElement>( 'input[placeholder="Search objects"]' );
    if ( search ) {
      Object.getOwnPropertyDescriptor( HTMLInputElement.prototype, "value" )!.set!.call( search, "Tree Spruce" );
      search.dispatchEvent( new Event( "input", { bubbles: true } ) );
    }
    const card = await waitFor( () => [...document.querySelectorAll<HTMLElement>( ".card" )].find( ( c ) => c.querySelector( ".name" )?.textContent === "Tree Spruce" ) ?? null, "Tree Spruce's card", 30000 );
    const cr   = card.getBoundingClientRect();
    card.dispatchEvent( new PointerEvent( "pointerdown", { clientX: cr.left + 20, clientY: cr.top + 20, button: 0, buttons: 1, pointerId: 71, bubbles: true } ) );
    window.dispatchEvent( new PointerEvent( "pointerup", { clientX: cr.left + 20, clientY: cr.top + 20, button: 0, buttons: 0, pointerId: 71, bubbles: true } ) );
    await sleep( 500 );
    const kindName = document.querySelector( ".props-body .tree-kind.on .name" )?.textContent;
    check( st().tool === "trees" && !!st().trees.kind && kindName === "Tree Spruce", `Tree Spruce clicked: added and picked ( ${st().trees.kind}, shown as ${kindName} )` );
    // ---- painted: dragged across the ground
    useEditor.setState( { trees: { ...st().trees, size: 40, density: 60 } } );
    await io.drag( ...scr( [-40, g( -40, 0 ), 0] ), ...scr( [40, g( 40, 0 ), 0] ), 900 );
    await sleep( 2500 );
    const painted = trees().length;
    check( painted >= 10 && upright(), `painted: ${painted} trees, all upright, as wide as deep, marked trees ( ${upright()} )` );
    log( "SNAP painted" );
    await sleep( 1500 );
    // ---- Shift: taken away under the brush
    await io.drag( ...scr( [-10, g( -10, 0 ), 0] ), ...scr( [10, g( 10, 0 ), 0] ), 500, 0, { shiftKey: true } );
    await sleep( 800 );
    check( trees().length < painted, `Shift-dragged: ${painted} -> ${trees().length}` );
    // ---- Mass Place Trees: 200
    const mass = [...document.querySelectorAll<HTMLButtonElement>( ".props-body button" )].find( ( b ) => b.textContent?.startsWith( "Mass Place Trees" ) );
    const n0   = trees().length;
    mass?.click();
    const field = await waitFor( () => document.querySelector<HTMLInputElement>( ".modal .ask-field input" ), "the number asked", 5000 );
    Object.getOwnPropertyDescriptor( HTMLInputElement.prototype, "value" )!.set!.call( field, "200" );
    field.dispatchEvent( new Event( "input", { bubbles: true } ) );
    [...document.querySelectorAll<HTMLButtonElement>( ".modal .actions button" )].find( ( b ) => b.textContent === "Place" )?.click();
    await waitFor( () => ( trees().length >= n0 + 150 ? true : null ), "the trees placed", 30000 ).catch( () => null );
    check( trees().length - n0 === 200 && upright(), `Mass Place Trees 200: ${trees().length - n0} placed, upright` );
    // ---- one placed by hand on a slope, Align to Surface on: a tree, upright
    const { newUid } = await import( "../../map/store" );
    const before = trees().length;
    useEditor.setState( { alignToSurface: true } );
    const spruce = st().customObjects.find( pieceIsTree )!;
    const hand   = { ...structuredClone( spruce ), uid: newUid(), rotation: { x: 18, y: 40, z: -12 }, tree: undefined, surface_type: "Jib" as const, can_magnetize: true };
    st().addCustom( hand );
    const got    = st().customObjects.find( ( o ) => o.uid === hand.uid )!;
    check( trees().length === before + 1 && pieceIsTree( got ) && !!got.tree && got.surface_type === "Generic" && Math.abs( got.rotation.x ) < 1e-3 && Math.abs( got.rotation.z ) < 1e-3, `a spruce put down tilted, a jib: a tree, upright, Generic ( ${got.rotation.x.toFixed( 2 )}, ${got.rotation.z.toFixed( 2 )}, ${got.surface_type} )` );
    // ---- tilted with the gizmo's way ( an update ): upright again
    st().updateCustom( "Rotate", [got.uid], ( o ) => ( { ...o, rotation: { x: 30, y: o.rotation.y, z: 0 } } ) );
    const after = st().customObjects.find( ( o ) => o.uid === got.uid )!;
    check( Math.abs( after.rotation.x ) < 1e-3, `turned 30° about X: stands upright again ( ${after.rotation.x.toFixed( 3 )} )` );
    // ---- the Outliner: the kind, how many; no row a tree
    await sleep( 600 );
    const rows     = [...document.querySelectorAll<HTMLElement>( ".tree .ol-row" )].map( ( r ) => `${r.querySelector( ".name" )?.textContent}|${r.querySelector( ".count" )?.textContent ?? ""}` );
    const kindRow  = rows.find( ( r ) => r.startsWith( "Tree Spruce|" ) );
    const treeRows = [...document.querySelectorAll<HTMLElement>( ".tree .ol-row" )].filter( ( r ) => r.querySelector( ".name" )?.textContent === "Tree Spruce" ).length;
    check( !!kindRow && Number( kindRow.split( "|" )[1] ) === trees().length && treeRows === 1, `the Outliner: ${rows.slice( 0, 4 ).join( ", " )}; ${treeRows} row for the spruces` );
    log( "SNAP outliner" );
    await sleep( 1500 );
    // ---- saved and exported: every tree a terrain tree
    const { saveProject, openProject } = await import( "../../map/project" );
    await saveProject();
    const saved   = JSON.parse( await ipc.readText( joinPath( proj, "project.json" ) ) ) as { objects: unknown[]; customObjects: unknown[]; chunks: { treePrototypes?: { instances?: number[] }[] }[] };
    const inProto = saved.chunks.reduce( ( n, c ) => n + ( c.treePrototypes ?? [] ).reduce( ( m, p ) => m + ( p.instances?.length ?? 0 ) / 28, 0 ), 0 );
    check( inProto === trees().length && saved.customObjects.length === 0 && saved.objects.length === 0, `saved: ${inProto} terrain trees in the chunks' prototypes, ${saved.customObjects.length} pieces and ${saved.objects.length} features besides` );
    const ex = await ipc.exportProject( proj, joinPath( dir, "trees.jbrmap" ) );
    check( ex.objects === 0, `exported: ${ex.objects} objects ( every tree a terrain tree )` );
    // ---- opened again
    const count = trees().length;
    await openProject( proj );
    await waitFor( () => !eng.veil.loading, "the veil", 120000 );
    await sleep( 1000 );
    check( trees().length === count && upright(), `opened again: ${trees().length} trees, upright` );
    log( fails.length ? `SELFTEST FAILED: ${fails.length} checks — ${fails.join( "; " )}` : "SELFTEST OK" );
  } catch ( err ) {
    log( `SELFTEST FAILED: ${err instanceof Error ? err.stack ?? err.message : err}` );
  }
}
