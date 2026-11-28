// The Trees tool, as Unity's terrain paints trees ( Paint Trees ): the map's tree kinds ( its prototypes ) and any
// added, one picked; a click and drag paints that kind over the ground inside the brush, as dense as asked, each tree
// upright, turned at random, as tall as asked ( and as wide, or as tall ), its colour a little darker at random; Shift
// takes away every tree under the brush, Ctrl only the picked kind's; Mass Place Trees puts a number down over the
// whole map. A stroke is one undo step. Every tree is a terrain tree ( map/treeRules.ts ).

import * as THREE from "three/webgpu";
import { toThree, type V3 } from "../../core/coords";
import { ipc } from "../../core/ipc";
import { pieceMatrix, transformCustom } from "../../core/transform";
import type { CustomObjectEntry, ObjectEntry, TreeMark } from "../../core/types";
import { history } from "../../map/history";
import { newUid, useEditor } from "../../map/store";
import { objectIsTree, pieceIsTree, type TreeSettings } from "../../map/treeRules";
import { terrain } from "../../terrain/terrain";

// ( the game draws its own trees at half their feature's size: map/trees.ts )
const GAME_TREE = 0.5;

// A tree kind: one of the game's ( a feature id ), an asset ( its id ), or one already on the map that came in with it
// ( its meshes ). Its key is the same for every tree of it.
export interface TreeKind { key: string; name: string; game?: string; asset?: string; count: number }

const meshesOf = ( parts: { mesh: string }[] ) => parts.map( ( p ) => p.mesh ).join( "|" );

/**
 * A tree's kind's key.
**/
export function kindKeyOf( t: ObjectEntry | CustomObjectEntry ): string {
  if ( "id" in t ) return `game:${t.id}`;
  return t.source?.id ? `asset:${t.source.id}` : `mesh:${meshesOf( t.tree?.kind?.parts ?? t.parts )}`;
}

const prettyId = ( id: string ) => id.replace( /_/g, " " ).replace( /\b\w/g, ( c ) => c.toUpperCase() );

/**
 * The map's tree kinds and how many of each, then any added with none yet.
**/
export function treeKinds( st = useEditor.getState() ): TreeKind[] {
  const out = new Map<string, TreeKind>();
  const add = ( key: string, name: string, more: Partial<TreeKind> ) => {
    const k = out.get( key ) ?? out.set( key, { key, name, count: 0, ...more } ).get( key )!;
    k.count++;
  };
  for ( const o of st.objects ) if ( objectIsTree( o ) ) add( kindKeyOf( o ), prettyId( o.id ), { game: o.id } );
  for ( const o of st.customObjects ) {
    if ( !pieceIsTree( o ) ) continue;
    const key = kindKeyOf( o ), asset = o.source?.id;
    add( key, ( asset && st.assetLibrary.find( ( e ) => e.id === asset )?.name ) || st.labels[o.uid] || treeName( o ), asset ? { asset } : {} );
  }
  for ( const a of st.trees.added ) if ( !out.has( a.key ) ) out.set( a.key, { ...a, count: 0 } );
  return [...out.values()];
}

// ( a piece tree's name: its first mesh's, LOD level aside )
const treeName = ( o: CustomObjectEntry ) => prettyId( ( o.parts[0]?.mesh.split( "/" ).at( -2 ) ?? "Tree" ).replace( /_LOD\d+$/i, "" ) );

/**
 * The trees of a kind on the map.
**/
const ofKind = ( key: string ) => ( t: ObjectEntry | CustomObjectEntry ) => kindKeyOf( t ) === key;

type Make = ( at: V3, yaw: number, w: number, h: number, color: TreeMark["color"] ) => { object?: ObjectEntry; piece?: CustomObjectEntry };

/**
 * How to make a tree of `kind`: a game tree feature, or a piece ( an asset's meshes brought into the map first, or a
 * tree of the kind already here, copied ).
**/
export async function treeMaker( kind: TreeKind, fresh: () => void ): Promise<Make | null> {
  if ( kind.game ) {
    const id = kind.game;
    return ( at, yaw, w, h, color ) => ( { object: { uid: newUid(), id, position: at, rotation: [0, yaw, 0], scale: [w * GAME_TREE, h * GAME_TREE, w * GAME_TREE], params: {}, tree: { color } } } );
  }
  let own: CustomObjectEntry | null = null;
  const st = useEditor.getState();
  if ( kind.asset ) {
    if ( !st.projectDir ) return null;
    const placed = await ipc.placeLibraryMeshes( st.projectDir, [kind.asset] );
    useEditor.setState( { library: placed[0]?.library ?? st.library } );
    fresh();
    const o = placed[0]?.object as CustomObjectEntry | undefined;
    if ( !o ) return null;
    own = transformCustom( { ...structuredClone( o ), uid: "" }, pieceMatrix( o ).invert() );
  } else {
    const sample = st.customObjects.find( ofKind( kind.key ) );
    if ( !sample ) return null;
    own = transformCustom( { ...structuredClone( sample ), uid: "" }, pieceMatrix( sample ).invert() );
  }
  const base   = own;
  const source = kind.asset;
  return ( at, yaw, w, h, color ) => {
    const m = new THREE.Matrix4().compose( toThree( at ), new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 1, 0 ), ( -yaw * Math.PI ) / 180 ), new THREE.Vector3( w, h, w ) );
    return { piece: transformCustom( { ...structuredClone( base ), uid: newUid(), tree: { color }, ...( source ? { source: { id: source, stamp: Date.now() } } : {} ) }, m ) };
  };
}

/**
 * Metres between trees for a density ( 0..100, Unity's Tree Density ).
**/
export const spacingFor = ( density: number ) => 2 + 23 * ( 1 - Math.min( 100, Math.max( 0, density ) ) / 100 ) ** 2;

/**
 * One tree's size, turn and colour, from the settings.
**/
function pick( s: TreeSettings ) {
  const range = ( r: [number, number] ) => r[0] + Math.random() * ( r[1] - r[0] );
  const h     = s.randomHeight ? range( s.heightRange ) : s.height;
  const w     = s.lockWidth ? h : s.randomWidth ? range( s.widthRange ) : s.width;
  const c     = Math.round( 255 * ( 1 - Math.random() * s.colorVariation ) );
  return { h, w, yaw: s.randomRotation ? Math.random() * 360 : 0, color: [c, c, c, 255] as TreeMark["color"] };
}

export class TreeStroke {
  private before = useEditor.getState();
  private last: [number, number] | null = null;
  private placed = 0;
  private removed = 0;

  // `erase`: "all" ( Shift ), "kind" ( Ctrl ), or none
  constructor( private kind: TreeKind | null, private make: Make | null, private erase: "all" | "kind" | null ) {}

  /**
   * The brush at a point of the ground ( Unity x, z ).
  **/
  dab( x: number, z: number ) {
    const s = useEditor.getState().trees, r = s.size / 2;
    if ( this.erase ) return this.takeAway( x, z, r );
    if ( !this.make ) return;
    const gap = spacingFor( s.density );
    if ( this.last && Math.hypot( x - this.last[0], z - this.last[1] ) < Math.min( gap, r ) ) return;
    this.last = [x, z];
    const st   = useEditor.getState();
    const near: [number, number][] = [
      ...st.objects.filter( objectIsTree ).map( ( o ): [number, number] => [o.position[0], o.position[2]] ),
      ...st.customObjects.filter( pieceIsTree ).map( ( o ): [number, number] => [o.position.x, o.position.z] ),
    ].filter( ( p ) => Math.hypot( p[0] - x, p[1] - z ) < r + gap );
    // ( as many as fit the brush at that spacing, a few tries each )
    const want    = Math.max( 1, Math.round( ( Math.PI * r * r ) / ( gap * gap ) * 0.35 ) );
    const objects: ObjectEntry[] = [], pieces: CustomObjectEntry[] = [];
    for ( let n = 0, tries = 0; n < want && tries < want * 6; tries++ ) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt( Math.random() ) * r;
      const px = x + Math.cos( a ) * d, pz = z + Math.sin( a ) * d, y = terrain.heightAt( px, pz );
      if ( Number.isNaN( y ) || near.some( ( p ) => Math.hypot( p[0] - px, p[1] - pz ) < gap ) ) continue;
      const t = pick( s ), made = this.make( [px, y, pz], t.yaw, t.w, t.h, t.color );
      if ( made.object ) objects.push( made.object );
      if ( made.piece ) pieces.push( made.piece );
      near.push( [px, pz] );
      n++;
    }
    if ( !objects.length && !pieces.length ) return;
    this.placed += objects.length + pieces.length;
    useEditor.setState( { objects: [...st.objects, ...objects], customObjects: [...st.customObjects, ...pieces] } );
  }

  private takeAway( x: number, z: number, r: number ) {
    const st   = useEditor.getState();
    const kind = this.erase === "kind" && this.kind ? ofKind( this.kind.key ) : () => true;
    const gone = ( t: ObjectEntry | CustomObjectEntry, at: [number, number] ) => kind( t ) && !st.locked[t.uid] && Math.hypot( at[0] - x, at[1] - z ) <= r;
    const objects = st.objects.filter( ( o ) => !( objectIsTree( o ) && gone( o, [o.position[0], o.position[2]] ) ) );
    const pieces  = st.customObjects.filter( ( o ) => !( pieceIsTree( o ) && gone( o, [o.position.x, o.position.z] ) ) );
    const n       = st.objects.length - objects.length + st.customObjects.length - pieces.length;
    if ( !n ) return;
    this.removed += n;
    useEditor.setState( { objects, customObjects: pieces } );
  }

  /**
   * The stroke done: one undo step.
  **/
  end() {
    if ( !this.placed && !this.removed ) return;
    commitTrees( this.before, this.erase ? `Erase ${this.removed} trees` : `Paint ${this.placed} trees` );
  }
}

/**
 * The trees changed since `before` made one undo step.
**/
function commitTrees( before: { objects: ObjectEntry[]; customObjects: CustomObjectEntry[] }, label: string ) {
  const st    = useEditor.getState();
  const after = { objects: st.objects, customObjects: st.customObjects };
  useEditor.setState( { dirty: true } );
  history.push( {
    label,
    undo: () => useEditor.setState( { objects: before.objects, customObjects: before.customObjects, dirty: true } ),
    redo: () => useEditor.setState( { ...after, dirty: true } ),
  } );
}

/**
 * Unity's Mass Place Trees: `count` trees of `kind` at random over the whole map's ground. How many went down.
**/
export async function massPlaceTrees( kind: TreeKind, count: number, fresh: () => void ): Promise<number> {
  const make = await treeMaker( kind, fresh );
  if ( !make || !terrain.chunks.length ) return 0;
  const before = useEditor.getState(), s = before.trees;
  const objects: ObjectEntry[] = [], pieces: CustomObjectEntry[] = [];
  for ( let n = 0, tries = 0; n < count && tries < count * 4; tries++ ) {
    const c = terrain.chunks[Math.floor( Math.random() * terrain.chunks.length )];
    const x = c.position[0] + Math.random() * c.size[0], z = c.position[2] + Math.random() * c.size[2], y = terrain.heightAt( x, z );
    if ( Number.isNaN( y ) ) continue;
    const t = pick( s ), made = make( [x, y, z], t.yaw, t.w, t.h, t.color );
    if ( made.object ) objects.push( made.object );
    if ( made.piece ) pieces.push( made.piece );
    n++;
  }
  useEditor.setState( { objects: [...before.objects, ...objects], customObjects: [...before.customObjects, ...pieces] } );
  commitTrees( before, `Mass place ${objects.length + pieces.length} trees` );
  return objects.length + pieces.length;
}
