import { describe, expect, it } from "vitest";
import { composeUnity, transformCustom } from "../../src/core/transform";
import type { CustomObjectEntry, ObjectEntry } from "../../src/core/types";
import { useEditor } from "../../src/map/store";
import { asTreeObject, asTreePiece, keepTrees, pieceIsTree } from "../../src/map/treeRules";

const part  = ( mesh: string, x = 0 ) => ( { mesh, local_position: { x, y: 0, z: 0 }, local_rotation: { x: 0, y: 0, z: 0 }, local_scale: { x: 1, y: 1, z: 1 }, materials: [], lod_group_index: -1, lod_index: 0, shadow_casting_mode: 1 } );
const piece = ( mesh: string, more: Partial<CustomObjectEntry> = {} ): CustomObjectEntry => ( {
  uid: "p1", surface_type: "Jib", can_stabilize: true, can_rotate: true, can_magnetize: true, intended_up_method: 0, disable_distance_culling: false, timed_visibility: false, visible_from_hour: 0, visible_until_hour: 24,
  position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, parts: [part( mesh ), part( mesh, 2 )], colliders: [], lod_groups: [], lights: [], ...more,
} );
const spruce = ( more: Partial<ObjectEntry> = {} ): ObjectEntry => ( { uid: "o1", id: "tree_spruce", position: [10, 0, 5], rotation: [0, 30, 0], scale: [1, 1, 1], params: {}, ...more } );

describe( "every tree a terrain tree ( as Unity's terrain has them )", () => {
  it( "a game tree feature tilted stands upright, facing the way it did, marked", () => {
    const t = asTreeObject( spruce( { rotation: [20, 30, 10] } ) );
    expect( t.rotation[0] ).toBe( 0 );
    expect( t.rotation[2] ).toBe( 0 );
    expect( t.rotation[1] ).toBeCloseTo( 30, 0 );
    expect( t.tree?.color ).toEqual( [255, 255, 255, 255] );
  } );

  it( "its width follows the handle dragged; already a tree, it's left as it is", () => {
    const was = asTreeObject( spruce() );
    expect( asTreeObject( { ...was, scale: [2, 1, 1] }, was ).scale ).toEqual( [2, 1, 2] );
    expect( asTreeObject( { ...was, scale: [1, 1, 3] }, was ).scale ).toEqual( [3, 1, 3] );
    expect( asTreeObject( was ) ).toBe( was );
  } );

  it( "a piece of the game's tree meshes is one; a tree piece tilted stands upright with its parts, a piece's settings gone", () => {
    expect( pieceIsTree( piece( "Features/tree_spruce/g0" ) ) ).toBe( true );
    expect( pieceIsTree( piece( "Models/rail/mesh" ) ) ).toBe( false );
    // ( tipped 90° about Z: its second part, 2 m along X, now straight up from the first )
    const tipped = transformCustom( piece( "Features/tree_spruce/g0" ), composeUnity( [0, 0, 0], [0, 0, 90], [1, 1, 1] ) );
    expect( tipped.parts[1].local_position.y ).toBeCloseTo( 2, 4 );
    const t = asTreePiece( tipped );
    expect( [t.rotation.x, t.rotation.z].map( ( v ) => ( ( v % 360 ) + 360 ) % 360 ) ).toEqual( [expect.closeTo( 0, 4 ), expect.closeTo( 0, 4 )] );
    expect( t.parts[1].local_position.y ).toBeCloseTo( 0, 4 );
    expect( Math.hypot( t.parts[1].local_position.x, t.parts[1].local_position.z ) ).toBeCloseTo( 2, 4 );
    expect( [t.surface_type, t.can_magnetize, !!t.tree] ).toEqual( ["Generic", false, true] );
  } );

  it( "only what changed is looked at; nothing to do, the same lists", () => {
    const objects = [spruce( { uid: "a" } ), { ...spruce( { uid: "b", id: "rail_long" } ), rotation: [20, 0, 0] as [number, number, number] }];
    const was     = { objects, customObjects: [] };
    expect( keepTrees( { objects }, was ).objects ).toBe( objects );
    const moved   = [{ ...objects[0], rotation: [15, 40, 0] as [number, number, number] }, objects[1]];
    const kept    = keepTrees( { objects: moved }, was ).objects!;
    expect( kept[0].rotation[0] ).toBe( 0 );
    expect( kept[1] ).toBe( objects[1] );
  } );

  it( "through the store: whatever puts a tree in, it's a terrain tree", () => {
    useEditor.setState( { objects: [], customObjects: [] } );
    useEditor.setState( { objects: [spruce( { rotation: [45, 10, 0], scale: [1, 2, 1.5] } )] } );
    const t = useEditor.getState().objects[0];
    expect( [t.rotation[0], t.rotation[2], t.scale[0] === t.scale[2], !!t.tree] ).toEqual( [0, 0, true, true] );
    useEditor.getState().addCustom( piece( "Features/tree_spruce/g0", { uid: "p9", rotation: { x: 30, y: 0, z: 0 } } ) );
    const p = useEditor.getState().customObjects.find( ( o ) => o.uid === "p9" )!;
    expect( [Math.abs( Math.round( p.rotation.x ) ), !!p.tree] ).toEqual( [0, true] );
  } );
} );
