import * as THREE from "three/webgpu";
import { ipc, joinPath } from "../../core/ipc";
import { toThree } from "../../core/coords";
import { useEditor } from "../../map/store";
import { terrain } from "../../terrain/terrain";
import { getEngine } from "../../ui/Viewport";
import { unknownGeo } from "../../viewport/render/objectsRenderer";
import { lookFor, settingsOf } from "../../viewport/render/objectsRenderer/looks";
import { domShot, log, plainNameOf, sleep, waitFor } from "../harness";

/**
 * Focused run ( STUDIO_SELFTEST=<...>/builtinmaps ): the full game's own maps, as a person gets at them: the start
 * window's From the Game… lists them after the player's own, and each opens from there; every feature in them known
 * ( the ones the app has no model of from the game's own list ), drawn in the game's look and picked by its size; one
 * of those in Properties with its settings; each map saved and written out again ( beside the test, for comparing with
 * the game's ); and one of the new features put down from the Place tool at the game's size. `only.txt`: map ids.
**/
export async function builtinMapsSelftest( dir: string ) {
  const fails: string[] = [];
  const check = ( ok: boolean, msg: string ) => {
    log( `${ok ? "ok" : "FAIL"}: ${msg}` );
    if ( !ok ) fails.push( msg );
  };
  try {
    const st      = () => useEditor.getState();
    const maps    = await ipc.listGameMaps();
    const builtin = maps.filter( ( m ) => m.builtin );
    check( builtin.length === 5, `the game's own maps: ${builtin.map( ( m ) => `${plainNameOf( m.name )} (${m.id}, ${( m.bytes / 1e6 ).toFixed( 0 )} MB)` ).join( ", " )}` );
    check( maps.findIndex( ( m ) => m.builtin ) === maps.filter( ( m ) => !m.builtin ).length, `the player's own first (${maps.filter( ( m ) => !m.builtin ).length}), then the game's` );
    const ids = ( await ipc.builtinMaps() ).map( ( [id] ) => id );
    check( builtin.every( ( m ) => ids.includes( m.id ) ), `Play knows them as the game's own: ${ids.join( ", " )}` );
    // the game's own list, beside the placeholders
    await waitFor( () => st().placeholders.some( ( p ) => p.game ), "the game's own list", 180000 );
    const listed = st().placeholders.filter( ( p ) => p.game );
    log( `${listed.length} features from the game's own list: ${listed.map( ( p ) => p.id ).join( ", " )}` );

    const only = ( await ipc.readText( joinPath( dir, "only.txt" ) ).catch( () => "" ) ).split( /[\s,]+/ ).filter( Boolean );
    // as the studio opens: an untitled map, the start window over it
    await ( await import( "../../map/project" ) ).startSession();
    let placed = false;
    for ( const m of builtin.filter( ( x ) => !only.length || only.includes( x.id ) ) ) {
      const label = plainNameOf( m.name ) || m.id;
      // From the Game…, as a person picks it
      useEditor.setState( { splash: true } );
      await sleep( 800 );
      const btn = [...document.querySelectorAll<HTMLElement>( ".bsplash-item" )].find( ( b ) => b.textContent?.includes( "From the Game" ) );
      if ( !btn ) throw new Error( "no From the Game… on the start window" );
      btn.click();
      const menu  = await waitFor( () => document.querySelector<HTMLElement>( ".bmenu" ), "the From the Game… menu" );
      await sleep( 300 );
      const items = [...menu.querySelectorAll<HTMLElement>( ".bmenu-item" )];
      // ( the game's own, under the line: one of the player's own can have the same name )
      const item  = items.filter( ( b ) => b.querySelector( ".lbl" )?.textContent?.trim() === label ).pop();
      check( !!item, `${label} in From the Game… (${items.map( ( b ) => b.querySelector( ".lbl" )?.textContent?.trim() ).join( " · " )})` );
      if ( !item ) continue;
      const before = st().projectDir, t0 = performance.now();
      item.click();
      // ( the map before is untitled: asked about whenever that comes, and let go as a person would )
      let asked = false;
      await waitFor( () => {
        const dont = [...document.querySelectorAll<HTMLButtonElement>( ".modal .actions button" )].find( ( b ) => b.textContent?.trim() === "Don't Save" );
        if ( dont && !asked ) {
          asked = true;
          log( `asked: ${document.querySelector( ".modal" )?.textContent?.slice( 0, 80 )}` );
          dont.click();
        }
        return st().projectDir && st().projectDir !== before ? true : null;
      }, `${label} opened`, 900000 );
      const eng = await waitFor( () => getEngine(), "engine", 120000 );
      await eng.ready;
      await sleep( 1500 );
      await waitFor( () => ( eng.veil.loading ? null : true ), `${label}'s pieces`, 900000 );
      await eng.objectsR.settled;
      await sleep( 1500 );
      const objs    = st().objects;
      const known   = new Set( st().placeholders.map( ( p ) => p.id ) );
      const unknown = [...new Set( objs.filter( ( o ) => !known.has( o.id ) ).map( ( o ) => o.id ) )];
      check(
        unknown.length === 0,
        `${label}: open in ${( ( performance.now() - t0 ) / 1000 ).toFixed( 0 )} s, ${objs.length} objects, ${st().customObjects.length} pieces, ${terrain.chunks.length} chunks; features not known: ${unknown.join( ", " ) || "none"}`,
      );
      await ipc.writeBinary( joinPath( dir, `${m.id}.png` ), await eng.pictures.capture() );

      // the game's own features the app has no model of: in the game's look, picked by their size
      const isNew = ( id: string ) => !!st().placeholders.find( ( p ) => p.id === id )?.game;
      const news  = objs.filter( ( o ) => isNew( o.id ) );
      const bare  = new Set<string>();
      let boxed   = 0;
      for ( const o of news ) {
        if ( !( await lookFor( o.id, settingsOf( o ) ).look ) ) bare.add( o.id );
        const mesh = eng.objectsR.objects.get( o.uid );
        if ( mesh && mesh.geometry !== unknownGeo ) boxed++;
      }
      const kinds = [...new Set( news.map( ( o ) => o.id ) )];
      // ( a gondola is a lift the app has no line for: kept as it is, not drawn )
      check( [...bare].every( ( id ) => id === "gondola" ), `${label}: ${news.length} of the game's new features (${kinds.join( ", " ) || "none"}); without a look: ${[...bare].join( ", " ) || "none"}` );
      check( boxed === news.length, `${label}: ${boxed} of ${news.length} picked by their size` );

      // one of them close up, and in Properties
      const show = news.find( ( o ) => /kicker_20m|net_fence|sunbed|flag|sign_2|fence_tux|snow_embankment/.test( o.id ) && !bare.has( o.id ) ) ?? news.find( ( o ) => !bare.has( o.id ) );
      if ( show ) {
        const info = st().placeholders.find( ( p ) => p.id === show.id )!;
        const size = info.boundsMax.map( ( v, i ) => ( v - info.boundsMin[i] ) * show.scale[i] );
        const r    = Math.max( 4, Math.hypot( ...size ) * 1.2 );
        const p    = show.position;
        eng.nav.lookAtUnity( [p[0] + r * 0.7, p[1] + r * 0.5, p[2] - r * 0.7], [p[0], p[1] + size[1] / 2, p[2]] );
        st().setTool( "select" );
        st().setSelection( [{ kind: "object", uid: show.uid }] );
        await sleep( 2500 );
        await ipc.writeBinary( joinPath( dir, `${m.id}-${show.id}.png` ), await eng.pictures.capture() );
        // ( every section of the panel: Transform, Parameters… )
        const props  = [...document.querySelectorAll<HTMLElement>( ".props" )].map( ( e ) => e.innerText ).join( " " );
        const params = info.parameters.map( ( q ) => q.name.replace( /[-_]/g, " " ) );
        const shown  = params.every( ( q ) => props.toLowerCase().includes( q.toLowerCase() ) ) && /size/i.test( props );
        check( shown, `${label}: ${show.id} in Properties (size ${size.map( ( v ) => v.toFixed( 1 ) ).join( " × " )} m; settings ${params.join( ", " ) || "none"})${shown ? "" : `: …${props.replace( /\s+/g, " " ).slice( -400 )}`}` );
        await domShot( [...document.querySelectorAll( ".props" )].pop()?.closest( "section" ) ?? null, joinPath( dir, `${m.id}-${show.id}-props.png` ) );
        st().setSelection( [] );
      }

      // saved, and written out again for the game ( beside the test, not in the game's folder )
      await ( await import( "../../map/project/save" ) ).saveProject();
      const r = await ipc.exportProject( st().projectDir!, joinPath( dir, `${m.id}.jbrmap` ) );
      log( `${label}: written out (${JSON.stringify( r ).slice( 0, 160 )})` );

      // one of the new features put down with the Place tool: the game's size, its settings as the game's
      if ( !placed ) {
        placed     = true;
        const at   = objs[0]?.position ?? [0, 0, 0];
        const g    = terrain.heightAt( at[0] + 6, at[2] + 6 );
        const hit  = toThree( [at[0] + 6, Number.isNaN( g ) ? at[1] : g, at[2] + 6] );
        const n    = st().objects.length;
        eng.placing.placeObject( "sunbed_v1", new THREE.Vector3( hit.x, hit.y, hit.z ) );
        await sleep( 1500 );
        const o    = st().objects[n];
        check( !!o && o.id === "sunbed_v1" && o.scale.every( ( v ) => v === 1 ) && o.params.color?.type === "String" && o.params.color.value === "Red", `a sunbed put down: ${o ? `${o.id} at scale ${o.scale.join( " " )}, ${JSON.stringify( o.params )}` : "nothing"}` );
        if ( o ) {
          const mesh = eng.objectsR.objects.get( o.uid );
          check( !!mesh && mesh.geometry !== unknownGeo && !!( await lookFor( o.id, settingsOf( o ) ).look ), "it's drawn in the game's look, picked by its size" );
          eng.nav.lookAtUnity( [o.position[0] + 3, o.position[1] + 2, o.position[2] - 3], o.position );
          await sleep( 2000 );
          await ipc.writeBinary( joinPath( dir, "placed-sunbed.png" ), await eng.pictures.capture() );
        }
        await ( await import( "../../map/project/save" ) ).saveProject();
      }
    }
    log( fails.length ? `SELFTEST FAILED: ${fails.length} checks: ${fails.join( " | " )}` : "SELFTEST OK" );
  } catch ( err ) {
    log( `SELFTEST FAILED: ${err instanceof Error ? err.stack ?? err.message : err}` );
  }
}
