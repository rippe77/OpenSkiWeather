;; One daylight ray for a batch of interior DEM cells. Output bytes are 0 shade, 1 sun, 255 unknown.
;; Rebuild from the repository root with wat2wasm scripts/wasm/sun.wat -o dist/sun.wasm
(module
(memory (export "memory") 1 512)
(func (export "scan") (param $pixels i32) (param $next i32)
 (param $rays i32) (param $end i32) (param $n i32)
 (local $p i32) (local $q i32) (local $base f64) (local $out i32) (local $z f64)
 (loop $pixel
  (local.set $p (i32.load (local.get $pixels)))
  (local.set $out (i32.const 255))
  (block $done
    (br_if $done (i32.lt_s (local.get $p) (i32.const 0)))
    (local.set $p (i32.shl (local.get $p) (i32.const 2)))
    (local.set $base (f64.promote_f32 (f32.load (local.get $p))))
    (local.set $q (local.get $rays))
    (local.set $out (i32.const 1))
    (loop $path
      (local.set $z (f64.promote_f32 (f32.load (i32.add (local.get $p) (i32.load (local.get $q))))))
      (if (f64.gt (local.get $z) (f64.add (local.get $base) (f64.load offset=8 (local.get $q))))
        (then (local.set $out (i32.const 0)) (br $done)))
      (if (f64.ne (local.get $z) (local.get $z)) (then (local.set $out (i32.const 255))))
      (local.set $q (i32.add (local.get $q) (i32.const 16)))
      (br_if $path (i32.lt_u (local.get $q) (local.get $end)))))
  (i32.store8 (local.get $next) (local.get $out))
  (local.set $next (i32.add (local.get $next) (i32.const 1)))
  (local.set $pixels (i32.add (local.get $pixels) (i32.const 4)))
  (local.set $n (i32.sub (local.get $n) (i32.const 1)))
  (br_if $pixel (local.get $n)))))
