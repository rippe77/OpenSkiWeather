;; One 256x256 Float32 DEM, RGBA8 output and 256 Float64 row scales.
;; Rebuild with wat2wasm scripts/wasm/contours.wat -o dist/contours.wasm
(module
 (memory (export "memory") 9)
 (func $get (param $ptr i32)(result f64) local.get $ptr f32.load f64.promote_f32)
 (func $clamp (param $v f64)(result f64) f64.const 0 local.get $v f64.max f64.const 1 f64.min)
 (func (export "run") (param $step f64)
  (local $i i32)(local $x i32)(local $y i32)(local $h f64)(local $m f64)(local $dx f64)(local $dy f64)
  (local $g f64)(local $light f64)(local $shade f64)(local $rise f64)(local $band f64)(local $major i32)
  (local $dist f64)(local $coverage f64)(local $space f64)(local $line f64)(local $alpha f64)
  (loop $row
   (local.set $m (f64.load offset=524288 (i32.mul (local.get $y)(i32.const 8))))
   (local.set $x (i32.const 0))
   (loop $col
    (local.set $h (call $get (local.get $i)))
    (local.set $alpha (f64.const 0))
    (local.set $dx (f64.div
      (f64.sub (call $get (i32.add (local.get $i)(select (i32.const 0)(i32.const 4)(i32.eq (local.get $x)(i32.const 255)))))
        (call $get (i32.sub (local.get $i)(select (i32.const 4)(i32.const 0)(local.get $x)))))
      (f64.mul (local.get $m) (select (f64.const 2)(f64.const 1)(i32.lt_u (i32.sub (local.get $x)(i32.const 1))(i32.const 254))))))
    (local.set $dy (f64.div
      (f64.sub (call $get (i32.add (local.get $i)(select (i32.const 0)(i32.const 1024)(i32.eq (local.get $y)(i32.const 255)))))
        (call $get (i32.sub (local.get $i)(select (i32.const 1024)(i32.const 0)(local.get $y)))))
      (f64.mul (local.get $m) (select (f64.const 2)(f64.const 1)(i32.lt_u (i32.sub (local.get $y)(i32.const 1))(i32.const 254))))))
    (local.set $g (f64.add (f64.mul (local.get $dx)(local.get $dx))(f64.mul (local.get $dy)(local.get $dy))))
    (if (i32.and (f64.gt (local.get $g)(f64.const 0))(f64.eq (local.get $h)(local.get $h))) (then
     (local.set $light (f64.div (f64.add (f64.const 1)(f64.mul (f64.const 0.75)(f64.add (local.get $dx)(local.get $dy))))(f64.sqrt (f64.add (f64.const 1)(local.get $g)))))
     (local.set $shade (f64.min (f64.const 0.52)(f64.max (f64.const 0)(f64.mul (f64.const 0.36)(f64.sub (f64.const 1)(local.get $light))))))
     (local.set $rise (f64.mul (f64.sqrt (local.get $g))(local.get $m)))
     (local.set $band (f64.floor (f64.add (f64.div (local.get $h)(local.get $step))(f64.const 0.5))))
     (local.set $major (i32.eqz (i32.rem_s (i32.trunc_f64_s (local.get $band))(i32.const 5))))
     (local.set $dist (f64.div (f64.abs (f64.sub (local.get $h)(f64.mul (local.get $band)(local.get $step))))(local.get $rise)))
     (local.set $coverage (call $clamp (f64.sub (select (f64.const 1.28)(f64.const 0.93)(local.get $major))(local.get $dist))))
     (local.set $space (f64.div (f64.mul (local.get $step)(select (f64.const 5)(f64.const 1)(local.get $major)))(local.get $rise)))
     (local.set $line (f64.mul (f64.mul (local.get $coverage)(call $clamp (f64.div (f64.sub (local.get $space)(f64.const 2))(f64.const 4))))(select (f64.const 0.88)(f64.const 0.54)(local.get $major))))
     (local.set $alpha (f64.add (local.get $shade)(f64.mul (f64.sub (f64.const 1)(local.get $shade))(local.get $line))))
    ))
    (i32.store offset=262144 (local.get $i)(select
       (i32.or (i32.const 0x443018)(i32.shl (i32.trunc_f64_s (f64.nearest (f64.mul (local.get $alpha)(f64.const 255))))(i32.const 24)))
       (i32.const 0)(f64.eq (local.get $h)(local.get $h))))
    (local.set $i (i32.add (local.get $i)(i32.const 4)))
    (br_if $col (i32.lt_u (local.tee $x (i32.add (local.get $x)(i32.const 1)))(i32.const 256)))
   )
   (br_if $row (i32.lt_u (local.tee $y (i32.add (local.get $y)(i32.const 1)))(i32.const 256)))
  )
 )
)
