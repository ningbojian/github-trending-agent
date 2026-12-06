/* 样品页专用：画像素猫、假二维码，不接任何真实接口。 */
(function () {
  /* GitHub 官方 mark 的 16×16 像素采样，和产品里的 githubCatSvg 同一套。 */
  var CAT = [
    '.....DDDDDD.....',
    '...DDDDDDDDDD...',
    '..DDDDDDDDDDDD..',
    '.DDD.DDDDDD.DDD.',
    '.DDD........DDD.',
    'DDDD........DDDD',
    'DDD..........DDD',
    'DDD..........DDD',
    'DDD..........DDD',
    'DDD..........DDD',
    'DDDD........DDDD',
    '.DDDDD....DDDDD.',
    '.DD.DD....DDDDD.',
    '..DD......DDDD..',
    '...DDD....DDD...',
    '................'
  ];

  function catSvg(size) {
    var rects = '';
    for (var y = 0; y < CAT.length; y += 1) {
      for (var x = 0; x < CAT[y].length; x += 1) {
        if (CAT[y][x] !== 'D') continue;
        rects += '<rect x="' + x + '" y="' + y + '" width="1" height="1" fill="#1a1c2c"/>';
      }
    }
    return '<svg viewBox="0 0 16 16" width="' + size + '" height="' + size +
      '" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      rects + '</svg>';
  }

  document.querySelectorAll('[data-cat]').forEach(function (el) {
    el.innerHTML = catSvg(Number(el.getAttribute('data-cat')) || 48);
  });

  /* 伪二维码：有定位角、有静区，看起来像真的，但不可扫描。 */
  function hash(x, y, seed) {
    var h = (x * 374761393 + y * 668265263 + seed * 69069) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function finderValue(x, y, n) {
    var boxes = [[0, 0], [n - 7, 0], [0, n - 7]];
    for (var i = 0; i < boxes.length; i += 1) {
      var bx = boxes[i][0];
      var by = boxes[i][1];
      if (x >= bx && x < bx + 7 && y >= by && y < by + 7) {
        var lx = x - bx;
        var ly = y - by;
        var ring = Math.min(lx, ly, 6 - lx, 6 - ly);
        return ring === 0 || ring === 2 || (lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4);
      }
    }
    return null;
  }

  function qrSvg(seed) {
    var n = 25;
    var rects = '';
    for (var y = 0; y < n; y += 1) {
      for (var x = 0; x < n; x += 1) {
        var finder = finderValue(x, y, n);
        var on;
        if (finder !== null) {
          on = finder;
        } else {
          var nearFinder =
            (x < 8 && y < 8) ||
            (x >= n - 8 && y < 8) ||
            (x < 8 && y >= n - 8);
          on = nearFinder ? false : hash(x, y, seed) > 0.52;
        }
        if (on) {
          rects += '<rect x="' + x + '" y="' + y + '" width="1" height="1" fill="#1a1c2c"/>';
        }
      }
    }
    return '<svg viewBox="0 0 ' + n + ' ' + n + '" shape-rendering="crispEdges" ' +
      'xmlns="http://www.w3.org/2000/svg"><rect width="' + n + '" height="' + n +
      '" fill="#fff"/>' + rects + '</svg>';
  }

  document.querySelectorAll('[data-qr]').forEach(function (el) {
    el.innerHTML = qrSvg(Number(el.getAttribute('data-qr')) || 1);
  });

  /* 邮箱表单只做视觉，不提交。 */
  window.fakeSubmit = function (event) {
    event.preventDefault();
    var msg = document.getElementById('form-msg');
    if (msg) msg.hidden = false;
    return false;
  };

  /* 滚动渐显：进入视口加 .in；不支持 IntersectionObserver 时直接显示。 */
  var reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function formatDelta(value) {
    if (value >= 1000) {
      return '+' + (value / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    }
    return '+' + value;
  }

  function animateDelta(el) {
    var target = Number(el.getAttribute('data-count'));
    if (!target || el.dataset.done) return;
    el.dataset.done = '1';
    if (reduceMotion) {
      el.textContent = formatDelta(target);
      return;
    }
    var start = 0;
    var duration = 700;
    function tick(now) {
      if (!start) start = now;
      var progress = Math.min(1, (now - start) / duration);
      var eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = formatDelta(Math.round(target * eased));
      if (progress < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function revealDelta(root) {
    root.querySelectorAll('[data-count]').forEach(animateDelta);
  }

  var revealEls = document.querySelectorAll('[data-reveal]');
  if ('IntersectionObserver' in window) {
    var revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        revealDelta(entry.target);
        revealObserver.unobserve(entry.target);
      });
    }, { threshold: 0.12 });
    revealEls.forEach(function (el) {
      revealObserver.observe(el);
    });
  } else {
    revealEls.forEach(function (el) {
      el.classList.add('in');
      revealDelta(el);
    });
  }

  /* 顶部阅读进度：只影响视觉，不改变内容。 */
  var progressBar = document.getElementById('progress-bar');
  if (progressBar) {
    var updateProgress = function () {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      var ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      progressBar.style.width = (ratio * 100).toFixed(1) + '%';
    };
    window.addEventListener('scroll', updateProgress, { passive: true });
    window.addEventListener('resize', updateProgress);
    updateProgress();
  }

  /* 底部订阅条：滚过封面才出现，减少一上来就催促的感觉。 */
  var sticky = document.getElementById('sticky');
  var cover = document.querySelector('.cover');
  if (sticky && cover && 'IntersectionObserver' in window) {
    var stickyObserver = new IntersectionObserver(function (entries) {
      sticky.classList.toggle('show', !entries[0].isIntersecting);
    }, { threshold: 0 });
    stickyObserver.observe(cover);
  } else if (sticky) {
    sticky.classList.add('show');
  }
})();
