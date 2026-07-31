/**
 * 棋盘渲染器 —— SVG 实现
 * - 绘制 9×10 交叉点棋盘
 * - 渲染棋子（红方/黑方不同颜色）
 * - 处理点击交互：选子、显示可走点、走子
 * - 走子动画
 * - 上一步标记、将军提示
 * - 视角翻转（联网模式下玩家己方始终在下）
 */
(function (root) {
  'use strict';

  const E = (typeof require === 'function' && typeof module !== 'undefined')
    ? require('./engine.js')
    : (typeof window !== 'undefined' ? window.XiangqiEngine : null);

  if (!E) throw new Error('XiangqiEngine 未加载');

  const { RED, BLACK, PIECE_CHARS, ROWS, COLS } = E;

  // 棋盘几何参数（与 PRD SVG 保持一致）
  const CELL = 48;            // 每格 48px
  const MARGIN_X = 36;        // 左右边距
  const MARGIN_Y = 36;       // 上下边距
  const BOARD_W = (COLS - 1) * CELL + MARGIN_X * 2; // 36 + 8*48 + 36 = 456
  const BOARD_H = (ROWS - 1) * CELL + MARGIN_Y * 2; // 36 + 9*48 + 36 = 504
  const PIECE_R = 20;        // 棋子半径
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // 主题色（沿用 PRD 视觉风格）
  const THEME = {
    classic: {
      boardBg: '#F0DDB8',
      boardBorder: '#C8A86A',
      boardInner: '#D4B886',
      gridLine: '#7A5C30',
      riverText: '#7A5C30',
      pieceBg: '#E8D5B0',
      redStroke: '#B91C1C',
      redText: '#B91C1C',
      blackStroke: '#1a1a1a',
      blackText: '#1a1a1a',
      highlight: 'rgba(200, 134, 46, 0.45)',
      lastMove: 'rgba(200, 134, 46, 0.25)',
      moveDot: 'rgba(185, 28, 28, 0.35)',
      moveRing: 'rgba(185, 28, 28, 0.6)',
      checkPulse: '#B91C1C'
    },
    jade: {
      boardBg: '#C8E6C9',
      boardBorder: '#4A7C59',
      boardInner: '#7CB89A',
      gridLine: '#1B4D2A',
      riverText: '#1B4D2A',
      pieceBg: '#E8F5E9',
      redStroke: '#B91C1C',
      redText: '#B91C1C',
      blackStroke: '#1a1a1a',
      blackText: '#1a1a1a',
      highlight: 'rgba(76, 175, 80, 0.5)',
      lastMove: 'rgba(76, 175, 80, 0.3)',
      moveDot: 'rgba(46, 125, 50, 0.4)',
      moveRing: 'rgba(46, 125, 50, 0.7)',
      checkPulse: '#B91C1C'
    },
    ink: {
      boardBg: '#F5F5F0',
      boardBorder: '#4A4A4A',
      boardInner: '#9E9E9E',
      gridLine: '#1a1a1a',
      riverText: '#1a1a1a',
      pieceBg: '#FAFAFA',
      redStroke: '#B91C1C',
      redText: '#B91C1C',
      blackStroke: '#1a1a1a',
      blackText: '#1a1a1a',
      highlight: 'rgba(74, 74, 74, 0.4)',
      lastMove: 'rgba(74, 74, 74, 0.2)',
      moveDot: 'rgba(185, 28, 28, 0.35)',
      moveRing: 'rgba(185, 28, 28, 0.6)',
      checkPulse: '#B91C1C'
    }
  };

  // 将 (row, col) 转为屏幕坐标 (x, y)
  // orientation = 'red' 时红方在下（默认初始视角）
  // orientation = 'black' 时翻转 180 度
  function toXY(row, col, orientation) {
    let r = row, c = col;
    if (orientation === BLACK) {
      r = ROWS - 1 - row;
      c = COLS - 1 - col;
    }
    return {
      x: MARGIN_X + c * CELL,
      y: MARGIN_Y + r * CELL
    };
  }

  // 将屏幕坐标转为 (row, col)，最近交叉点
  function toRowCol(x, y, orientation) {
    const c = Math.round((x - MARGIN_X) / CELL);
    const r = Math.round((y - MARGIN_Y) / CELL);
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) return null;
    if (orientation === BLACK) {
      return { row: ROWS - 1 - r, col: COLS - 1 - c };
    }
    return { row: r, col: c };
  }

  function el(tag, attrs, text) {
    const e = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const k in attrs) e.setAttribute(k, attrs[k]);
    }
    if (text != null) e.textContent = text;
    return e;
  }

  class BoardRenderer {
    constructor(container, options) {
      this.container = container;
      this.options = Object.assign({
        theme: 'classic',
        orientation: RED,
        showHints: true,    // 显示可走点
        showLastMove: true, // 显示上一步标记
        interactive: true,
        pieceStyle: 'kaiti', // 棋子字体：kaiti / song / li
        onSelect: null,     // (row, col) => void
        onMove: null        // (from, to) => void
      }, options || {});

      this.theme = THEME[this.options.theme] || THEME.classic;
      this.board = null;
      this.selected = null;        // {row, col}
      this.legalTargets = [];      // [[r,c], ...]
      this.lastMove = null;        // {from, to}
      this.checkKing = null;       // {row, col} 被将军的王
      this.svg = null;
      this.layers = {};
      this._build();
    }

    _build() {
      // 清空容器
      this.container.innerHTML = '';
      const svg = el('svg', {
        viewBox: `0 0 ${BOARD_W} ${BOARD_H}`,
        width: '100%',
        height: '100%',
        preserveAspectRatio: 'xMidYMid meet',
        style: 'display:block;max-height:75vh;'
      });
      this.svg = svg;

      // 图层：背景、装饰、棋子、覆盖标记
      const bgLayer = el('g', { 'class': 'layer-bg' });
      const decoLayer = el('g', { 'class': 'layer-deco' });
      const pieceLayer = el('g', { 'class': 'layer-piece' });
      const overlayLayer = el('g', { 'class': 'layer-overlay' });

      this.layers = { bg: bgLayer, deco: decoLayer, piece: pieceLayer, overlay: overlayLayer };
      svg.appendChild(bgLayer);
      svg.appendChild(decoLayer);
      svg.appendChild(pieceLayer);
      svg.appendChild(overlayLayer);

      this._drawBoard();
      this.container.appendChild(svg);

      // 交互绑定
      if (this.options.interactive) {
        svg.addEventListener('click', (e) => this._handleClick(e));
      }
    }

    _drawBoard() {
      const t = this.theme;
      const bg = this.layers.bg;
      bg.innerHTML = '';

      // 棋盘背景
      bg.appendChild(el('rect', {
        x: 0, y: 0, width: BOARD_W, height: BOARD_H, rx: 8,
        fill: t.boardBg, stroke: t.boardBorder, 'stroke-width': 2
      }));
      bg.appendChild(el('rect', {
        x: 4, y: 4, width: BOARD_W - 8, height: BOARD_H - 8, rx: 6,
        fill: 'none', stroke: t.boardInner, 'stroke-width': 1
      }));

      // 横线 10 条
      for (let r = 0; r < ROWS; r++) {
        const y = MARGIN_Y + r * CELL;
        const x1 = MARGIN_X;
        const x2 = MARGIN_X + (COLS - 1) * CELL;
        bg.appendChild(el('line', {
          x1, y1: y, x2, y2: y, stroke: t.gridLine, 'stroke-width': 1.5
        }));
      }

      // 竖线 9 条：外侧两条贯通，内侧 7 条在楚河中断
      const leftX = MARGIN_X;
      const rightX = MARGIN_X + (COLS - 1) * CELL;
      const topY = MARGIN_Y;
      const botY = MARGIN_Y + (ROWS - 1) * CELL;
      const riverTopY = MARGIN_Y + 4 * CELL;
      const riverBotY = MARGIN_Y + 5 * CELL;
      // 外侧 2 条
      bg.appendChild(el('line', { x1: leftX, y1: topY, x2: leftX, y2: botY, stroke: t.gridLine, 'stroke-width': 1.5 }));
      bg.appendChild(el('line', { x1: rightX, y1: topY, x2: rightX, y2: botY, stroke: t.gridLine, 'stroke-width': 1.5 }));
      // 内侧 7 条（col 1-7）
      for (let c = 1; c < COLS - 1; c++) {
        const x = MARGIN_X + c * CELL;
        bg.appendChild(el('line', { x1: x, y1: topY, x2: x, y2: riverTopY, stroke: t.gridLine, 'stroke-width': 1.5 }));
        bg.appendChild(el('line', { x1: x, y1: riverBotY, x2: x, y2: botY, stroke: t.gridLine, 'stroke-width': 1.5 }));
      }

      // 楚河汉界文字
      const riverY = (riverTopY + riverBotY) / 2 + 6;
      const riverText1 = el('text', {
        x: MARGIN_X + 1.5 * CELL, y: riverY,
        'font-family': 'serif', 'font-size': 22, 'font-weight': 'bold',
        fill: t.riverText, opacity: 0.55, 'text-anchor': 'middle'
      }, '楚 河');
      const riverText2 = el('text', {
        x: MARGIN_X + 6.5 * CELL, y: riverY,
        'font-family': 'serif', 'font-size': 22, 'font-weight': 'bold',
        fill: t.riverText, opacity: 0.55, 'text-anchor': 'middle'
      }, '漢 界');
      bg.appendChild(riverText1);
      bg.appendChild(riverText2);

      // 九宫斜线（上下两个九宫）
      // 上方九宫：(3,0)-(5,2) 矩形，对角线连接 (3,0)-(5,2) 和 (5,0)-(3,2)
      const palaceTop = [
        [MARGIN_X + 3 * CELL, MARGIN_Y + 0 * CELL, MARGIN_X + 5 * CELL, MARGIN_Y + 2 * CELL],
        [MARGIN_X + 5 * CELL, MARGIN_Y + 0 * CELL, MARGIN_X + 3 * CELL, MARGIN_Y + 2 * CELL]
      ];
      const palaceBot = [
        [MARGIN_X + 3 * CELL, MARGIN_Y + 7 * CELL, MARGIN_X + 5 * CELL, MARGIN_Y + 9 * CELL],
        [MARGIN_X + 5 * CELL, MARGIN_Y + 7 * CELL, MARGIN_X + 3 * CELL, MARGIN_Y + 9 * CELL]
      ];
      [...palaceTop, ...palaceBot].forEach(([x1, y1, x2, y2]) => {
        bg.appendChild(el('line', { x1, y1, x2, y2, stroke: t.gridLine, 'stroke-width': 1.5 }));
      });

      // 位置标记（炮和兵的起始位 L 形）
      const markerPoints = [
        [1, 2], [7, 2], // 黑炮位 col 1,7 row 2
        [0, 3], [2, 3], [4, 3], [6, 3], [8, 3], // 黑卒位 row 3
        [1, 7], [7, 7], // 红炮位
        [0, 6], [2, 6], [4, 6], [6, 6], [8, 6]  // 红兵位
      ];
      markerPoints.forEach(([c, r]) => {
        const { x, y } = toXY(r, c, this.options.orientation);
        bg.appendChild(this._makeMarker(x, y, t.gridLine));
      });
    }

    _makeMarker(x, y, color) {
      const g = el('g', { transform: `translate(${x},${y})`, stroke: color, 'stroke-width': 1, fill: 'none', opacity: 0.6 });
      const d = 4, len = 6;
      // 四个角的 L 形
      const corners = [
        [-d - len, -d, -d - len, -d, -d - len, -d - len, -d - len, -d, -d - len, -d, -d - len, -d, -d, -d - len],
        // 简化：四个 L 形用 path
      ];
      // 使用 path 画 4 个 L
      const paths = [
        `M ${-d - len} ${-d} L ${-d - len} ${-d - len} L ${-d} ${-d - len}`,
        `M ${d + len} ${-d} L ${d + len} ${-d - len} L ${d} ${-d - len}`,
        `M ${-d - len} ${d} L ${-d - len} ${d + len} L ${-d} ${d + len}`,
        `M ${d + len} ${d} L ${d + len} ${d + len} L ${d} ${d + len}`
      ];
      paths.forEach(d => g.appendChild(el('path', { d })));
      return g;
    }

    setBoard(board) {
      this.board = board;
      this._renderPieces();
    }

    _renderPieces() {
      const layer = this.layers.piece;
      layer.innerHTML = '';
      if (!this.board) return;
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const p = this.board[r][c];
          if (p) {
            const piece = this._makePiece(p, r, c);
            layer.appendChild(piece);
          }
        }
      }
      this._renderOverlay();
    }

    _makePiece(piece, row, col) {
      const t = this.theme;
      const { x, y } = toXY(row, col, this.options.orientation);
      const isRed = piece.color === RED;
      const g = el('g', {
        'data-row': row, 'data-col': col,
        'data-type': piece.type, 'data-color': piece.color,
        transform: `translate(${x},${y})`,
        'class': 'piece' + (this.selected && this.selected.row === row && this.selected.col === col ? ' selected' : '')
      });
      // 阴影
      g.appendChild(el('circle', {
        cx: 1, cy: 2, r: PIECE_R, fill: 'rgba(0,0,0,0.18)'
      }));
      // 棋子底
      g.appendChild(el('circle', {
        cx: 0, cy: 0, r: PIECE_R, fill: t.pieceBg,
        stroke: isRed ? t.redStroke : t.blackStroke, 'stroke-width': 2
      }));
      // 内圈细线
      g.appendChild(el('circle', {
        cx: 0, cy: 0, r: PIECE_R - 4, fill: 'none',
        stroke: isRed ? t.redStroke : t.blackStroke, 'stroke-width': 0.7, opacity: 0.5
      }));
      // 文字
      const fontFamilies = {
        kaiti: "'STKaiti', 'KaiTi', '楷体', 'KaiTi_GB2312', serif",
        song: "'STSong', 'SimSun', '宋体', 'Songti SC', serif",
        li: "'STLiti', 'LiSu', '隶书', 'STLiti', serif"
      };
      const ff = fontFamilies[this.options.pieceStyle] || fontFamilies.kaiti;
      g.appendChild(el('text', {
        x: 0, y: 1,
        'font-family': ff,
        'font-size': 22, 'font-weight': 'bold',
        'text-anchor': 'middle', 'dominant-baseline': 'central',
        fill: isRed ? t.redText : t.blackText
      }, PIECE_CHARS[piece.color][piece.type]));
      return g;
    }

    _renderOverlay() {
      const layer = this.layers.overlay;
      layer.innerHTML = '';
      const t = this.theme;

      // 上一步标记
      if (this.options.showLastMove && this.lastMove) {
        [this.lastMove.from, this.lastMove.to].forEach(([r, c]) => {
          const { x, y } = toXY(r, c, this.options.orientation);
          layer.appendChild(el('rect', {
            x: x - PIECE_R - 2, y: y - PIECE_R - 2,
            width: (PIECE_R + 2) * 2, height: (PIECE_R + 2) * 2,
            rx: 4, fill: t.lastMove
          }));
        });
      }

      // 选中棋子高亮
      if (this.selected) {
        const { x, y } = toXY(this.selected.row, this.selected.col, this.options.orientation);
        layer.appendChild(el('circle', {
          cx: x, cy: y, r: PIECE_R + 3,
          fill: 'none', stroke: '#C8862E', 'stroke-width': 2.5, 'class': 'select-ring'
        }));
      }

      // 可走点提示
      if (this.options.showHints && this.selected) {
        this.legalTargets.forEach(([r, c]) => {
          const { x, y } = toXY(r, c, this.options.orientation);
          const targetPiece = this.board[r][c];
          if (targetPiece) {
            // 可吃子：红色圆环
            layer.appendChild(el('circle', {
              cx: x, cy: y, r: PIECE_R + 2,
              fill: 'none', stroke: t.moveRing, 'stroke-width': 2.5
            }));
          } else {
            // 空位：半透明圆点
            layer.appendChild(el('circle', {
              cx: x, cy: y, r: 7, fill: t.moveDot
            }));
          }
        });
      }

      // 将军提示：被将军的王红色脉冲
      if (this.checkKing) {
        const { x, y } = toXY(this.checkKing.row, this.checkKing.col, this.options.orientation);
        const ring = el('circle', {
          cx: x, cy: y, r: PIECE_R + 4,
          fill: 'none', stroke: t.checkPulse, 'stroke-width': 3, 'class': 'check-pulse'
        });
        layer.appendChild(ring);
      }
    }

    _handleClick(e) {
      const pt = this._getSVGPoint(e);
      const rc = toRowCol(pt.x, pt.y, this.options.orientation);
      if (!rc) {
        return;
      }
      if (this.options.onSelect) this.options.onSelect(rc.row, rc.col);
    }

    _getSVGPoint(e) {
      // 使用 getScreenCTM 正确处理 viewBox + preserveAspectRatio 的 letterbox 偏移
      // 该矩阵已内置 viewBox 变换与 meet 居中偏移，逆变换即可得到用户坐标
      const pt = this.svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const ctm = this.svg.getScreenCTM();
      if (ctm) {
        const inv = ctm.inverse();
        return { x: pt.matrixTransform(inv).x, y: pt.matrixTransform(inv).y };
      }
      // 回退：基于 getBoundingClientRect + preserveAspectRatio 手算 letterbox 偏移
      const rect = this.svg.getBoundingClientRect();
      const viewBox = this.svg.viewBox.baseVal;
      if (!viewBox || !viewBox.width || !viewBox.height || !rect.width || !rect.height) {
        return { x: e.clientX, y: e.clientY };
      }
      const vbAspect = viewBox.width / viewBox.height;
      const rectAspect = rect.width / rect.height;
      let scale, offX = 0, offY = 0;
      if (rectAspect > vbAspect) {
        // 容器更宽 -> meet 以高度为基准，左右留白
        scale = viewBox.height / rect.height;
        offX = (rect.width - viewBox.width / scale) / 2;
      } else {
        scale = viewBox.width / rect.width;
        offY = (rect.height - viewBox.height / scale) / 2;
      }
      return {
        x: (e.clientX - rect.left - offX) * scale + viewBox.x,
        y: (e.clientY - rect.top - offY) * scale + viewBox.y
      };
    }

    // ===== 公共 API =====

    // 设置棋盘并触发重渲染（带动画）
    setBoardAnimated(newBoard, fromMove) {
      // 先做走子动画，再更新棋盘
      if (fromMove) {
        this._animateMove(fromMove, () => {
          this.board = newBoard;
          this._renderPieces();
        });
      } else {
        this.board = newBoard;
        this._renderPieces();
      }
    }

    _animateMove(move, done) {
      const { from, to } = move;
      const piece = this.board[from[0]][from[1]];
      if (!piece) { done && done(); return; }

      // 找到原 piece 元素
      const pieceEls = this.layers.piece.querySelectorAll('g.piece');
      let movingEl = null;
      pieceEls.forEach(g => {
        if (+g.getAttribute('data-row') === from[0] && +g.getAttribute('data-col') === from[1]) {
          movingEl = g;
        }
      });
      if (!movingEl) { done && done(); return; }

      // 更新被吃棋子（缩小淡出）
      const target = this.board[to[0]][to[1]];
      if (target) {
        let capturedEl = null;
        pieceEls.forEach(g => {
          if (+g.getAttribute('data-row') === to[0] && +g.getAttribute('data-col') === to[1]) {
            capturedEl = g;
          }
        });
        if (capturedEl) {
          capturedEl.style.transition = 'transform 250ms ease-in, opacity 250ms ease-in';
          capturedEl.style.transform = capturedEl.getAttribute('transform') + ' scale(0.3)';
          capturedEl.style.opacity = '0';
        }
      }

      // 移动棋子（位置过渡）
      const fromXY = toXY(from[0], from[1], this.options.orientation);
      const toXY_p = toXY(to[0], to[1], this.options.orientation);
      movingEl.style.transition = 'transform 300ms ease-in-out';
      // SVG transform 动画：直接修改 transform 属性
      requestAnimationFrame(() => {
        movingEl.setAttribute('transform', `translate(${toXY_p.x},${toXY_p.y})`);
      });

      // 动画结束后回调
      setTimeout(() => {
        done && done();
      }, 320);
    }

    // 选中棋子，显示可走点
    selectPiece(row, col, legalTargets) {
      this.selected = { row, col };
      this.legalTargets = legalTargets || [];
      this._renderOverlay();
      // 重新渲染棋子以加 selected class
      this._renderPieces();
    }

    // 取消选中
    deselect() {
      this.selected = null;
      this.legalTargets = [];
      this._renderOverlay();
      this._renderPieces();
    }

    setLastMove(from, to) {
      this.lastMove = { from, to };
      this._renderOverlay();
    }

    clearLastMove() {
      this.lastMove = null;
      this._renderOverlay();
    }

    setCheckKing(row, col) {
      this.checkKing = { row, col };
      this._renderOverlay();
    }

    clearCheckKing() {
      this.checkKing = null;
      this._renderOverlay();
    }

    // 设置被将军的王位置（传 null 清除）
    setCheck(kingPos) {
      this.checkKing = kingPos ? { row: kingPos[0], col: kingPos[1] } : null;
      this._renderOverlay();
    }

    setOrientation(orientation) {
      this.options.orientation = orientation;
      this._drawBoard();
      this._renderPieces();
    }

    setTheme(themeName) {
      if (!THEME[themeName]) return;
      this.options.theme = themeName;
      this.theme = THEME[themeName];
      this._drawBoard();
      this._renderPieces();
    }

    setShowHints(show) {
      this.options.showHints = show;
      this._renderOverlay();
    }

    setShowLastMove(show) {
      this.options.showLastMove = show;
      this._renderOverlay();
    }

    setPieceStyle(style) {
      this.options.pieceStyle = style;
      this._renderPieces();
    }
  }

  // 暴露
  const api = { BoardRenderer, THEME, toXY, toRowCol, BOARD_W, BOARD_H };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.XiangqiBoard = api;
})(this);
