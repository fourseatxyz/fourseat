/* Runs before first paint: lets CSS know scripts work and whether motion is welcome. */
(function (d) {
  var c = d.documentElement.classList
  c.add('js')
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) c.add('calm')
})(document)
