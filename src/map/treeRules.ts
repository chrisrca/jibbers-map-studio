// Trees as Unity's terrain has them: every tree a terrain tree ( saved into its chunk's tree prototypes, map/trees.ts ),
// never a piece of its own. The game draws terrain trees together and its F6 menu turns them off or sets how far their
// detail goes; a tree saved as an object gets none of that. A terrain tree stands upright: turned only about up, as wide
// as it's deep, with none of a piece's own settings ( which a tree prototype hasn't ). So whatever puts a tree on the
// map ( placing, pasting, the gizmo, the Trees brush, opening a map, undo ), it's kept that way here: the store passes
// every change of its objects through keepTrees.
//
// A tree is the game's own ( a feature whose id starts with "tree", or a piece of only its meshes ), or a piece marked
// a tree ( TreeMark: the Trees brush puts it on, and an asset with Tree ticked carries it ).

import * as THREE from "three/webgpu";
import { quatToUnityEuler, unityEulerToQuat } from "../core/coords";
import { composeUnity, pieceMatrix, transformCustom } from "../core/transform";
import { arr3, type CustomObjectEntry, type ObjectEntry, type TreeMark } from "../core/types";

const WHITE: TreeMark["color"] = [255, 255, 255, 255];

// The Trees tool's settings ( viewport/tools/treeBrush.ts ), as Unity's Paint Trees has them.
export type TreeSettings = {
  // the picked kind's key, and the kinds added ( Unity's Add Tree: on the list with none painted yet )
  kind:           string | null;
  added:          { key: string; name: string; game?: string; asset?: string }[];
  size:           number;
  density:        number;
  randomHeight:   boolean;
  height:         number;
  heightRange:    [number, number];
  lockWidth:      boolean;
  randomWidth:    boolean;
  width:          number;
  widthRange:     [number, number];
  randomRotation: boolean;
  colorVariation: number;
};

export const TREE_DEFAULTS: TreeSettings = {
  kind: null, added: [], size: 40, density: 50, randomHeight: true, height: 1, heightRange: [0.8, 1.2], lockWidth: true, randomWidth: true, width: 1,
  widthRange: [0.8, 1.2], randomRotation: true, colorVariation: 0.2,
};


// ( a tree piece's settings, as a tree prototype has them: none )
export const TREE_SETTINGS = {
  surface_type: "Generic", can_stabilize: false, can_rotate: false, can_magnetize: false, intended_up_method: 0, disable_distance_culling: false, timed_visibility: false,
  visible_from_hour: 0, visible_until_hour: 24, lights: [],
} as const satisfies Partial<CustomObjectEntry>;

/**
 * Whether a feature id is one of the game's trees.
**/
export const isGameTreeId = ( id: string ) => /^tree/i.test( id );

/**
 * Whether a piece is only the game's tree meshes ( a game tree brought in as a piece ).
**/
export const isGameTreePiece = ( o: { parts: { mesh: string }[] } ) => o.parts.length > 0 && o.parts.every( ( p ) => /^Features\/tree[^/]*\//i.test( p.mesh ) );

export const objectIsTree = ( o: ObjectEntry ) => !!o.tree || isGameTreeId( o.id );
export const pieceIsTree  = ( o: CustomObjectEntry ) => !!o.tree || isGameTreePiece( o );

/**
 * The turn about up of a turn ( Unity's degrees ): which way it faces, flattened.
**/
function yawOf( rot: [number, number, number] ): number {
  const q = unityEulerToQuat( rot ), f = new THREE.Vector3( 0, 0, 1 ).applyQuaternion( q );
  // ( lying on its side or upside down: by which way its right points instead )
  if ( Math.hypot( f.x, f.z ) < 1e-3 ) {
    const r = new THREE.Vector3( 1, 0, 0 ).applyQuaternion( q );
    f.set( -r.z, 0, r.x );
  }
  return quatToUnityEuler( new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 1, 0 ), Math.atan2( f.x, f.z ) ) )[1];
}

const near = ( a: number, b: number ) => Math.abs( a - b ) < 1e-4;
// ( a turn's angle about X or Z nothing at all, however many times round )
const none    = ( a: number ) => { const m = ( ( a % 360 ) + 360 ) % 360; return near( m, 0 ) || near( m, 360 ); };
const upright = ( r: [number, number, number] ) => none( r[0] ) && none( r[2] );

/**
 * The width a tree keeps when its sizes across disagree: the one that changed ( a gizmo's X or Z handle ), else their
 * middle.
**/
function widthOf( s: [number, number, number], was?: [number, number, number] ) {
  if ( was && near( was[0], was[2] ) ) return near( s[0], was[0] ) ? s[2] : s[0];
  return ( s[0] + s[2] ) / 2;
}

/**
 * A game tree feature as a terrain tree: upright, as wide as deep, marked. The same object when it already is.
**/
export function asTreeObject( o: ObjectEntry, was?: ObjectEntry ): ObjectEntry {
  const rot = upright( o.rotation ) ? o.rotation : ( [0, yawOf( o.rotation ), 0] as [number, number, number] );
  const w   = near( o.scale[0], o.scale[2] ) ? o.scale[0] : widthOf( o.scale, was?.scale );
  if ( o.tree && rot === o.rotation && w === o.scale[0] && near( o.scale[2], w ) && !Object.keys( o.params ).length ) return o;
  return { ...o, rotation: rot, scale: [w, o.scale[1], w], params: {}, tree: o.tree ?? { color: WHITE } };
}

/**
 * A piece as a terrain tree: upright, as wide as deep, none of a piece's own settings, marked. Its parts move with it
 * ( they're kept where they are in the map ). The same piece when it already is.
**/
export function asTreePiece( o: CustomObjectEntry, was?: CustomObjectEntry ): CustomObjectEntry {
  const r = arr3( o.rotation ), s = arr3( o.scale );
  let out = o;
  if ( !upright( r ) || !near( s[0], s[2] ) ) {
    const w      = near( s[0], s[2] ) ? s[0] : widthOf( s, was ? arr3( was.scale ) : undefined );
    const want   = composeUnity( arr3( o.position ), [0, upright( r ) ? r[1] : yawOf( r ), 0], [w, s[1], w] );
    out          = transformCustom( o, want.multiply( pieceMatrix( o ).invert() ) );
  }
  const plain = ( Object.keys( TREE_SETTINGS ) as ( keyof typeof TREE_SETTINGS )[] ).every( ( k ) => JSON.stringify( out[k] ) === JSON.stringify( TREE_SETTINGS[k] ) );
  if ( out === o && plain && o.tree ) return o;
  return { ...out, ...TREE_SETTINGS, lights: [], tree: o.tree ?? { color: WHITE } };
}

/**
 * The map's objects and pieces with every tree kept a terrain tree ( only those that changed since `was` looked at ).
 * The same lists when nothing needed it.
**/
export function keepTrees<T extends { objects?: ObjectEntry[]; customObjects?: CustomObjectEntry[] }>( next: T, was: { objects: ObjectEntry[]; customObjects: CustomObjectEntry[] } ): T {
  let out = next;
  const fix = <E extends { uid: string }>( list: E[] | undefined, old: E[], isTree: ( e: E ) => boolean, as: ( e: E, w?: E ) => E ): E[] | undefined => {
    if ( !list || list === old ) return list;
    let byUid: Map<string, E> | null = null;
    let changed: E[] | null = null;
    for ( let i = 0; i < list.length; i++ ) {
      const e = list[i];
      if ( e === old[i] || !isTree( e ) ) continue;
      byUid ??= new Map( old.map( ( x ) => [x.uid, x] ) );
      const w = byUid.get( e.uid );
      if ( w === e ) continue;
      const f = as( e, w );
      if ( f !== e ) ( changed ??= list.slice() )[i] = f;
    }
    return changed ?? list;
  };
  const objects       = fix( next.objects, was.objects, objectIsTree, asTreeObject );
  const customObjects = fix( next.customObjects, was.customObjects, pieceIsTree, asTreePiece );
  if ( objects !== next.objects || customObjects !== next.customObjects ) out = { ...next, ...( objects ? { objects } : {} ), ...( customObjects ? { customObjects } : {} ) };
  return out;
}
