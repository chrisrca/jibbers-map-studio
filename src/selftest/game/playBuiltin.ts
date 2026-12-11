import { ipc, joinPath } from "../../core/ipc";
import type { ObjectEntry } from "../../core/types";
import { newUid, useEditor } from "../../map/store";
import { terrain } from "../../terrain/terrain";
import { getEngine } from "../../ui/Viewport";
import { log, sleep, waitFor } from "../harness";
import { inMap, pad } from "./inGame";

/**
 * Focused run ( STUDIO_SELFTEST=<...>/playbuiltin ): one of the full game's own maps played from the studio. Its
 * Playtest Map brought in from the game's folder, the game's new features ( the ones the app has no model of ) added
 * in a row by its first spawn, each in every colour it has, the map given an id of its own ( the game skips a map
 * under one of its own ids ) and played: the rider in the map, and the game's pieces for every one of them in its
 * scene ( studio-renderers.json, as the link wrote it, kept in the folder: how the game colours them ).
**/
export async function playBuiltinSelftest( dir: string ) {
  const { playInGame, importMap } = await import( "../../map/project" );
  const fails: string[] = [];
  const check = ( ok: boolean, msg: string ) => {
    log( `${ok ? "ok" : "FAIL"}: ${msg}` );
    if ( !ok ) fails.push( msg );
  };
  try {
    const src = ( await ipc.listGameMaps() ).find( ( m ) => m.builtin && m.id === "playtest" );
    if ( !src ) throw new Error( "the game's Playtest Map isn't there" );
    await importMap( src.path, joinPath( dir, "playtest.jbrproj" ) );
    const eng = await waitFor( () => getEngine(), "engine", 120000 );
    await eng.ready;
    useEditor.setState( { splash: false } );
    await waitFor( () => ( eng.veil.loading ? null : true ), "the map's pieces", 600000 );
    const st = () => useEditor.getState();
    await waitFor( () => st().placeholders.some( ( p ) => p.game ), "the game's own list", 180000 );
    st().setMap( "Test id", { id: "studio-test-builtin", name: "Studio test builtin" } );
    // the new features in a row by the first spawn ( ten metres apart, a row a feature, a column a colour )
    const spawn = st().spawns[0]?.position ?? [0, terrain.heightAt( 0, 0 ), 0];
    const news  = st().placeholders.filter( ( p ) => p.game && !/^test|placeholder|\(\d+\)/i.test( p.id ) && !p.parameters.some( ( q ) => q.name === "speed" ) );
    const where: { id: string; colour: string | null; at: [number, number, number] }[] = [];
    const added: ObjectEntry[] = [];
    news.forEach( ( f, row ) => {
      const colour  = f.parameters.find( ( p ) => p.name === "color" );
      const options = colour?.options ?? [null];
      options.forEach( ( c, k ) => {
        const x = spawn[0] + 30 + k * 12, z = spawn[2] + 30 + row * 12, g = terrain.heightAt( x, z );
        const at: [number, number, number] = [x, Number.isNaN( g ) ? spawn[1] : g, z];
        const params: ObjectEntry["params"] = {};
        for ( const p of f.parameters ) if ( p.type === "selection" ) params[p.name] = { type: "String", value: String( p.default ) };
        if ( c ) params.color = { type: "String", value: c };
        added.push( { uid: newUid(), id: f.id, position: at, rotation: [0, 0, 0], scale: [1, 1, 1], params } );
        where.push( { id: f.id, colour: c, at } );
      } );
    } );
    useEditor.setState( { objects: [...st().objects, ...added], gamePoppedOut: false } );
    await ipc.writeText( joinPath( dir, "placed.json" ), JSON.stringify( where ) );
    log( `${added.length} of the game's new features put in (${news.length} kinds), ${st().objects.length} objects in all` );
    await sleep( 1000 );
    const out = joinPath( ( await ipc.appInfo() ).mapsDir, "..", "studio-renderers.json" );
    await ipc.recycle( out ).catch( () => {} );
    await pad();
    const t0 = performance.now();
    await playInGame();
    await inMap( "the Playtest Map, with the new features" );
    log( `in the map ${( ( performance.now() - t0 ) / 1000 ).toFixed( 0 )} s after Play` );
    let text = "";
    for ( let k = 0; k < 120 && !text; k++ ) {
      await sleep( 500 );
      text = await ipc.readText( out ).catch( () => "" );
    }
    if ( !text ) throw new Error( "the link wrote nothing of the scene's pieces" );
    // ( written as the map came in, its objects still coming: asked for again once they're all in )
    await sleep( 20000 );
    await ipc.recycle( out ).catch( () => {} );
    await ipc.writeText( joinPath( ( await ipc.appInfo() ).mapsDir, "..", "studio-renderers.req" ), "" );
    text = "";
    for ( let k = 0; k < 120 && !text; k++ ) {
      await sleep( 500 );
      text = await ipc.readText( out ).catch( () => "" );
    }
    if ( !text ) throw new Error( "the link wrote nothing of the scene's pieces when asked again" );
    await ipc.writeText( joinPath( dir, "renderers.json" ), text );
    type Drawn = { at?: [number, number, number]; object?: string[] };
    const drawn = JSON.parse( text ) as Drawn[];
    // each one put in: a piece of the game's drawn where it stands, or one of its own a way off ( a door's 15 m from its
    // middle )
    const missing = where.filter( ( w ) =>
      !drawn.some( ( r ) => {
        const d = r.at ? Math.hypot( r.at[0] - w.at[0], r.at[2] - w.at[2] ) : Infinity;
        return d < 5 || ( d < 30 && !!r.object?.includes( `${w.id}(Clone)` ) );
      } ),
    );
    check( missing.length === 0, `the game drew ${where.length - missing.length} of the ${where.length} put in; not seen: ${[...new Set( missing.map( ( m ) => m.id ) )].join( ", " ) || "none"} (${drawn.length} renderers in the scene)` );
    // the game's own view ( its camera as it is ), every 20 s for a minute and a half: its loading screen gone
    for ( let n = 0; n < 5; n++ ) {
      await sleep( 20000 );
      const shot = joinPath( dir, `game-${n}.png` );
      await ipc.writeText( joinPath( ( await ipc.appInfo() ).mapsDir, "..", "studio-shot.json" ), JSON.stringify( { path: shot } ) );
      let got = false;
      for ( let k = 0; k < 60 && !got; k++ ) {
        await sleep( 500 );
        got = await ipc.readBinary( shot ).then( ( b ) => b.byteLength > 1000, () => false );
      }
      log( `the game's view ${n}: ${got ? `game-${n}.png` : "no screenshot"}` );
    }
    log( fails.length ? `SELFTEST FAILED: ${fails.join( " | " )}` : "SELFTEST OK" );
  } catch ( err ) {
    log( `SELFTEST FAILED: ${err instanceof Error ? err.stack ?? err.message : err}` );
  } finally {
    await ipc.gamePad( null ).catch( () => {} );
    await ipc.gameClose().catch( () => {} );
    // ( the game lets go of the map a while after it's closed )
    const map = joinPath( ( await ipc.appInfo() ).mapsDir, "studio-test-builtin.jbrmap" );
    for ( let k = 0; k < 90; k++ ) {
      await sleep( 1000 );
      if ( await ipc.recycle( map ).then( () => true, () => false ) ) break;
    }
    if ( await ipc.pathExists( map ).catch( () => false ) ) log( `FAIL: the test's map is still in the game's folder: ${map}` );
  }
}
