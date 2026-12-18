export function createModelPreview(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true });
  if (!gl) throw new Error('当前浏览器无法启用 WebGL 2，仍可以导出 3MF。');

  function shader(type, source) {
    const result = gl.createShader(type);
    gl.shaderSource(result, source);
    gl.compileShader(result);
    if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error('无法初始化 3D 预览。');
    return result;
  }

  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, `#version 300 es
    layout(location = 0) in vec3 position;
    uniform vec3 center;
    uniform vec2 viewportScale;
    uniform vec2 angle;
    uniform vec2 offset;
    uniform vec2 gridHalf;
    uniform bool gridPass;
    uniform float scale;
    out vec3 view;
    out vec2 gridPosition;
    void main() {
      gridPosition = position.xy * gridHalf;
      vec3 world = gridPass ? vec3(center.xy + gridPosition, -0.05) : position;
      vec3 p = (world - center) * scale;
      float c = cos(angle.x), s = sin(angle.x), t = angle.y;
      vec2 q = vec2(c*p.x - s*p.y, s*p.x + c*p.y);
      view = vec3(q.x, q.y*cos(t) + p.z*sin(t), -q.y*sin(t) + p.z*cos(t));
      // Positive view.z points toward the camera. A smaller w makes nearer geometry larger.
      float perspective = 1.0 - view.z * 0.45;
      gl_Position = vec4(view.xy * viewportScale + offset * perspective, -view.z * 0.5, perspective);
    }`));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    in vec3 view;
    in vec2 gridPosition;
    uniform vec3 tint;
    uniform vec2 gridHalf;
    uniform bool gridPass;
    out vec4 pixel;
    void main() {
      if (gridPass) {
        vec2 pixelSize = max(fwidth(gridPosition), vec2(0.001));
        vec2 interval = abs(mod(gridPosition + 5.0, 10.0) - 5.0) / pixelSize;
        vec2 axis = abs(gridPosition) / pixelSize;
        vec2 edge = (gridHalf - abs(gridPosition)) / pixelSize;
        float line = 1.0 - smoothstep(0.15, 0.95, min(interval.x, interval.y));
        float centerLine = 1.0 - smoothstep(0.55, 1.65, min(axis.x, axis.y));
        float border = 1.0 - smoothstep(0.1, 1.25, min(edge.x, edge.y));
        vec3 color = mix(vec3(0.12, 0.14, 0.13), vec3(0.28, 0.33, 0.30), max(line, border));
        pixel = vec4(mix(color, vec3(0.55, 0.62, 0.57), centerLine), 1.0);
        return;
      }
      vec3 normal = normalize(cross(dFdx(view), dFdy(view)));
      float diffuse = max(0.0, dot(normal, normalize(vec3(-0.4, 0.5, 1.0))));
      pixel = vec4(tint * (0.52 + diffuse * 0.48), 1.0);
    }`));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('无法初始化 3D 预览。');
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  const uniforms = Object.fromEntries(['center', 'viewportScale', 'angle', 'scale', 'tint', 'offset', 'gridHalf', 'gridPass']
    .map(name => [name, gl.getUniformLocation(program, name)]));
  const gridBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), gl.STATIC_DRAW);
  let gridWidth = 250;
  let gridLength = 250;
  let buffers = [];
  let model;
  let yaw = -0.55;
  let tilt = 0.82;
  let zoom = 1;
  let offsetX = 0;
  let offsetY = 0;
  let drag;

  function draw() {
    if (!model || canvas.hidden || canvas.clientWidth === 0 || canvas.clientHeight === 0) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform3f(uniforms.center, model.width / 2, model.height / 2, model.depth / 2);
    gl.uniform1f(uniforms.scale, 1.85 / Math.hypot(Math.max(gridWidth, model.width), Math.max(gridLength, model.height), model.depth));
    gl.uniform2f(uniforms.viewportScale, height / width * zoom, zoom);
    gl.uniform2f(uniforms.angle, yaw, tilt);
    gl.uniform2f(uniforms.offset, offsetX, offsetY);
    gl.uniform2f(uniforms.gridHalf, gridWidth / 2, gridLength / 2);
    gl.uniform1i(uniforms.gridPass, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.uniform1i(uniforms.gridPass, 0);
    for (const part of buffers) {
      gl.uniform3fv(uniforms.tint, part.tint);
      gl.bindBuffer(gl.ARRAY_BUFFER, part.positions);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.triangles);
      gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
    }
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, pan: event.altKey };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    if (drag.pan) {
      offsetX += 2 * (event.clientX - drag.x) / canvas.clientWidth;
      offsetY -= 2 * (event.clientY - drag.y) / canvas.clientHeight;
    } else {
      yaw += (event.clientX - drag.x) * 0.012;
      tilt = Math.max(0, Math.min(1.55, tilt - (event.clientY - drag.y) * 0.012));
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    draw();
  });
  canvas.addEventListener('lostpointercapture', () => { drag = null; });
  new ResizeObserver(draw).observe(canvas);

  return {
    draw,
    setGridSize(width, length) {
      if (gridWidth === width && gridLength === length) return;
      gridWidth = width;
      gridLength = length;
      draw();
    },
    resetPosition() {
      offsetX = offsetY = 0;
      draw();
    },
    setZoom(value) {
      zoom = value;
      draw();
    },
    setModel(next) {
      if (model === next) return;
      model = next;
      for (const part of buffers) {
        gl.deleteBuffer(part.positions);
        gl.deleteBuffer(part.triangles);
      }
      buffers = model.parts.map(part => {
        const positions = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, positions);
        gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(part.positions), gl.STATIC_DRAW);
        const triangles = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triangles);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(part.triangles), gl.STATIC_DRAW);
        const tint = part.name === '底板' ? [0.55, 0.72, 0.62] : [0.98, 0.72, 0.4];
        return { positions, triangles, count: part.triangles.length, tint };
      });
      draw();
    },
  };
}
