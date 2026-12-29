// Places numbered markers and highlights on screenshots, from the element boxes
// recorded when the screenshots were captured (assets/screens/boxes.js).
//   <figure class="shot" data-shot="07-grid" data-marks="card:1:tl, fab:2" data-hl="fab">
// anchors: tl tr bl br t b l r c (default r = middle of the right edge)
(function () {
  var B = window.SHOT_BOXES || {};
  var winctl = '<span class="winctl" aria-hidden="true"><i></i><i></i><i></i></span>';
  document.querySelectorAll('figure.shot').forEach(function (fig) {
    var name = fig.dataset.shot;
    var frame = fig.querySelector('.shot-frame');
    if (!frame) {
      frame = document.createElement('div');
      frame.className = 'shot-frame';
      var img = document.createElement('img');
      img.src = 'assets/screens/' + name + '.webp';
      img.alt = fig.dataset.alt || '';
      img.width = 2238;
      img.height = 1520;
      frame.appendChild(img);
      fig.insertBefore(frame, fig.firstChild);
    }
    frame.insertAdjacentHTML('beforeend', winctl);
    // keep the numbered legend on the same page as its picture
    var next = fig.nextElementSibling;
    if (next && next.classList.contains('legend')) fig.appendChild(next);
    var box = B[name];
    if (!box) return;
    var vw = box._vw, vh = box._vh;
    function pct(v, total) { return (v / total) * 100 + '%'; }
    (fig.dataset.hl || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (key) {
      var r = box[key];
      if (!r) return;
      var pad = 4;
      var d = document.createElement('span');
      d.className = 'hl';
      d.style.left = pct(r.x - pad, vw);
      d.style.top = pct(r.y - pad, vh);
      d.style.width = pct(r.w + pad * 2, vw);
      d.style.height = pct(r.h + pad * 2, vh);
      frame.appendChild(d);
    });
    (fig.dataset.marks || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (spec) {
      var p = spec.split(':');
      var r = box[p[0]];
      if (!r) return;
      var a = p[2] || 'r';
      var x = r.x + r.w / 2, y = r.y + r.h / 2;
      if (a.indexOf('l') >= 0) x = r.x;
      if (a.indexOf('r') >= 0) x = r.x + r.w;
      if (a.indexOf('t') >= 0) y = r.y;
      if (a.indexOf('b') >= 0) y = r.y + r.h;
      var dx = +(p[3] || 0), dy = +(p[4] || 0);
      var m = document.createElement('span');
      m.className = 'mark';
      m.textContent = p[1];
      m.style.left = pct(Math.min(Math.max(x + dx, 12), vw - 12), vw);
      m.style.top = pct(Math.min(Math.max(y + dy, 12), vh - 12), vh);
      frame.appendChild(m);
    });
  });
})();
