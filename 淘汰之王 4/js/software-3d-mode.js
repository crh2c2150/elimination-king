/* Pure software 3D raster mode: block all WebGL contexts, force Soft3D Z-Buffer */
window.__FORCE_NO_WEBGL = true;
(function(){
  if (typeof HTMLCanvasElement !== 'undefined') {
    var _origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type) {
      if (typeof type === 'string' && type.toLowerCase().indexOf('webgl') !== -1) return null;
      return _origGetContext.apply(this, arguments);
    };
  }
})();
