//! Conservative rejection for nonlinear CCD on compound robots and field meshes.
//! Only discard separated swept bounds. Potential contacts still use Parry's
//! original time-of-impact calculation, traversal order and penetration rules.
use rapier3d::na::{Isometry3, Vector3};
use rapier3d::parry::bounding_volume::{Aabb, BoundingVolume};
use rapier3d::parry::query::{
    details, ClosestPoints, Contact, DefaultQueryDispatcher, NonlinearRigidMotion, QueryDispatcher,
    ShapeCastHit, ShapeCastOptions, Unsupported,
};
use rapier3d::parry::shape::Shape;

pub(super) struct SweptBounds;

fn bounds(m: &NonlinearRigidMotion, s: &dyn Shape, t: f64, duration: f64) -> Aabb {
    let pos = m.position_at_time(t);
    let mut bb = s.compute_aabb(&pos);
    let shift = m.linvel * duration;
    for k in 0..3 {
        bb.mins[k] += shift[k].min(0.);
        bb.maxs[k] += shift[k].max(0.);
    }
    // Every point travels at most radius * angle from its translated
    // start. Include the offset to the actual pivot of an articulated part.
    let spin = m.angvel.norm() * duration;
    if spin > 0. {
        let sphere = s.compute_local_bounding_sphere();
        let reach = (sphere.center - m.local_center).norm() + sphere.radius;
        bb.loosen(spin * reach);
    }
    // One micrometre of slack for touching surfaces.
    bb.loosened(1e-6)
}

impl QueryDispatcher for SweptBounds {
    fn cast_shapes_nonlinear(
        &self,
        ma: &NonlinearRigidMotion,
        a: &dyn Shape,
        mb: &NonlinearRigidMotion,
        b: &dyn Shape,
        start: f64,
        end: f64,
        stop: bool,
    ) -> Result<Option<ShapeCastHit>, Unsupported> {
        if !bounds(ma, a, start, end - start).intersects(&bounds(mb, b, start, end - start)) {
            return Ok(None);
        }
        // Pass this dispatcher down the same BVH so that each wheel,
        // chassis part and triangle is tested before the expensive cast.
        if let Some(c) = a.as_composite_shape() {
            Ok(details::cast_shapes_nonlinear_composite_shape_shape(
                self, ma, c, mb, b, start, end, stop,
            ))
        } else if let Some(c) = b.as_composite_shape() {
            Ok(details::cast_shapes_nonlinear_shape_composite_shape(
                self, ma, a, mb, c, start, end, stop,
            ))
        } else {
            DefaultQueryDispatcher.cast_shapes_nonlinear(ma, a, mb, b, start, end, stop)
        }
    }
    fn intersection_test(
        &self,
        p: &Isometry3<f64>,
        a: &dyn Shape,
        b: &dyn Shape,
    ) -> Result<bool, Unsupported> {
        DefaultQueryDispatcher.intersection_test(p, a, b)
    }
    fn distance(
        &self,
        p: &Isometry3<f64>,
        a: &dyn Shape,
        b: &dyn Shape,
    ) -> Result<f64, Unsupported> {
        DefaultQueryDispatcher.distance(p, a, b)
    }
    fn contact(
        &self,
        p: &Isometry3<f64>,
        a: &dyn Shape,
        b: &dyn Shape,
        d: f64,
    ) -> Result<Option<Contact>, Unsupported> {
        DefaultQueryDispatcher.contact(p, a, b, d)
    }
    fn closest_points(
        &self,
        p: &Isometry3<f64>,
        a: &dyn Shape,
        b: &dyn Shape,
        d: f64,
    ) -> Result<ClosestPoints, Unsupported> {
        DefaultQueryDispatcher.closest_points(p, a, b, d)
    }
    fn cast_shapes(
        &self,
        p: &Isometry3<f64>,
        v: &Vector3<f64>,
        a: &dyn Shape,
        b: &dyn Shape,
        o: ShapeCastOptions,
    ) -> Result<Option<ShapeCastHit>, Unsupported> {
        DefaultQueryDispatcher.cast_shapes(p, v, a, b, o)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rapier3d::na::Point3;
    use rapier3d::parry::shape::{Ball, Cuboid, SharedShape};
    use std::f64::consts::PI;

    #[test]
    fn offset_rotation_and_translation_stay_in_swept_box() {
        let part = Cuboid::new(Vector3::new(0.2, 0.03, 0.08));
        let motion = NonlinearRigidMotion::new(
            Isometry3::translation(3., -4., 1.),
            Point3::new(0.9, 0., 0.),
            Vector3::new(-2., 1., 0.3),
            Vector3::new(0., 0., PI),
        );
        let envelope = bounds(&motion, &part, 0.1, 0.8);
        for sample in 0..=80 {
            let pose = motion.position_at_time(0.1 + sample as f64 / 100.);
            assert!(envelope.contains(&part.compute_aabb(&pose)));
        }
    }

    #[test]
    fn fast_compound_crosses_thin_wall_between_endpoints() {
        let hull = SharedShape::compound(vec![
            (Isometry3::identity(), SharedShape::ball(0.025)),
            (Isometry3::translation(0., 1., 0.), SharedShape::ball(0.018)),
        ]);
        let wall = Cuboid::new(Vector3::new(0.001, 0.2, 0.2));
        let fixed = NonlinearRigidMotion::identity();
        let drive = NonlinearRigidMotion::new(
            Isometry3::translation(-0.05, 0., 0.),
            Point3::origin(),
            Vector3::new(12., 0., 0.),
            Vector3::zeros(),
        );
        for reverse in [false, true] {
            let cast = |d: &dyn QueryDispatcher| {
                if reverse {
                    d.cast_shapes_nonlinear(
                        &fixed,
                        &wall,
                        &drive,
                        hull.as_ref(),
                        0.,
                        1. / 120.,
                        false,
                    )
                } else {
                    d.cast_shapes_nonlinear(
                        &drive,
                        hull.as_ref(),
                        &fixed,
                        &wall,
                        0.,
                        1. / 120.,
                        false,
                    )
                }
            };
            let expected = cast(&DefaultQueryDispatcher).unwrap().unwrap();
            let actual = cast(&SweptBounds).unwrap().unwrap();
            assert_eq!(actual.time_of_impact, expected.time_of_impact);
        }
        let far = NonlinearRigidMotion::constant_position(Isometry3::translation(0., 0., 1.));
        assert!(SweptBounds
            .cast_shapes_nonlinear(
                &drive,
                hull.as_ref(),
                &far,
                &Ball::new(0.1),
                0.,
                1. / 120.,
                false
            )
            .unwrap()
            .is_none());
    }
}
