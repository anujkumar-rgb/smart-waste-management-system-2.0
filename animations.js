/**
 * ============================================================================
 * EcoClear Motion & Scroll Choreography Engine
 * Powered by GSAP + ScrollTrigger, Motion Spring Physics & Lenis Smooth Scroll
 * ============================================================================
 */
(function () {
  'use strict';

  const prefersReducedMotion = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let lenisInstance = null;

  // --------------------------------------------------------------------------
  // 1. Scroll Progress Bar (Motion useScroll pattern, GPU scaleX only)
  // --------------------------------------------------------------------------
  function initScrollProgressRibbon() {
    let bar = document.getElementById('scrollProgressBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'scrollProgressBar';
      bar.className = 'scroll-progress-bar';
      document.body.prepend(bar);
    }

    const updateProgress = () => {
      const doc = document.documentElement;
      const scrollTop = window.scrollY || doc.scrollTop || 0;
      const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
      const progress = Math.min(1, Math.max(0, scrollTop / maxScroll));
      bar.style.transform = `scaleX(${progress.toFixed(4)})`;
    };

    window.addEventListener('scroll', updateProgress, { passive: true });
    updateProgress();
    return updateProgress;
  }

  // --------------------------------------------------------------------------
  // 2. Lenis Inertia Smooth Scroll (with Map & Modal Isolation)
  // --------------------------------------------------------------------------
  function initLenisSmoothScroll(onScrollCallback) {
    if (prefersReducedMotion()) return;
    if (typeof window.Lenis !== 'function') return;

    try {
      lenisInstance = new window.Lenis({
        duration: 1.05,
        easing: t => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
        smoothWheel: true,
        wheelMultiplier: 0.95,
        prevent: node => {
          if (!node || !node.closest) return false;
          // Do not hijack scrolling inside modals, Leaflet maps, 3D canvases, or horizontal tables
          return Boolean(
            node.closest('.modal-overlay.active') ||
            node.closest('.leaflet-container') ||
            node.closest('#cityTwin3DViewport') ||
            node.closest('#hero3DCanvasContainer') ||
            node.closest('.table-responsive') ||
            node.closest('#adminDashboard .auth-tabs')
          );
        }
      });

      if (typeof window.ScrollTrigger !== 'undefined' && typeof window.gsap !== 'undefined') {
        lenisInstance.on('scroll', () => {
          window.ScrollTrigger.update();
          if (onScrollCallback) onScrollCallback();
        });
        window.gsap.ticker.add(time => {
          lenisInstance.raf(time * 1000);
        });
        window.gsap.ticker.lagSmoothing(0);
      } else {
        const raf = time => {
          lenisInstance.raf(time);
          if (onScrollCallback) onScrollCallback();
          requestAnimationFrame(raf);
        };
        requestAnimationFrame(raf);
      }

      // Smooth anchor links (e.g., #redemptionStoreSection)
      document.addEventListener('click', e => {
        const link = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
        if (!link) return;
        const targetId = link.getAttribute('href');
        if (!targetId || targetId === '#') return;
        const targetEl = document.querySelector(targetId);
        if (targetEl && lenisInstance) {
          e.preventDefault();
          lenisInstance.scrollTo(targetEl, { offset: -78 });
        }
      });

      window.EcoClearLenis = lenisInstance;
    } catch (err) {
      console.warn('Lenis initialization skipped:', err.message);
    }
  }

  // --------------------------------------------------------------------------
  // 3. GSAP Entrance & Dashboard Switch Choreography
  // --------------------------------------------------------------------------
  function animateElementGroup(elements, { y = 16, stagger = 0.055, duration = 0.48 } = {}) {
    if (prefersReducedMotion() || !elements || elements.length === 0) return;

    if (typeof window.gsap !== 'undefined') {
      window.gsap.fromTo(
        elements,
        { opacity: 0, y },
        {
          opacity: 1,
          y: 0,
          duration,
          stagger,
          ease: 'power3.out',
          clearProps: 'transform,opacity'
        }
      );
      return;
    }

    // Zero-dependency Web Animations API fallback
    Array.from(elements).forEach((el, idx) => {
      if (typeof el.animate !== 'function') return;
      el.animate(
        [
          { opacity: 0, transform: `translateY(${y}px)` },
          { opacity: 1, transform: 'translateY(0px)' }
        ],
        {
          duration: Math.round(duration * 1000),
          delay: Math.round(idx * stagger * 1000),
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          fill: 'both'
        }
      );
    });
  }

  function animateNumericCounters(rootEl) {
    if (prefersReducedMotion() || !rootEl) return;
    const counters = rootEl.querySelectorAll('.stat-number, .stat-hero-number');
    counters.forEach(el => {
      if (el.dataset.animatedOnce === '1') return;
      const raw = (el.textContent || '').trim();
      const match = raw.match(/^([\d,.]+)(.*)$/);
      if (!match) return;
      const numVal = parseFloat(match[1].replace(/,/g, ''));
      if (!Number.isFinite(numVal) || numVal <= 0) return;

      const suffix = match[2] || '';
      const hasDecimal = match[1].includes('.');
      const decimals = hasDecimal ? (match[1].split('.')[1] || '').length : 0;
      el.dataset.animatedOnce = '1';

      if (typeof window.gsap !== 'undefined') {
        const proxy = { val: 0 };
        window.gsap.to(proxy, {
          val: numVal,
          duration: 0.75,
          ease: 'power2.out',
          onUpdate: () => {
            el.textContent = (decimals > 0 ? proxy.val.toFixed(decimals) : Math.round(proxy.val)) + suffix;
          }
        });
      }
    });
  }

  function initGsapChoreography() {
    if (prefersReducedMotion()) return;

    if (typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined') {
      window.gsap.registerPlugin(window.ScrollTrigger);
    }

    // A. Auth Landing Gateway Entrance
    const authView = document.getElementById('authView');
    if (authView && getComputedStyle(authView).display !== 'none') {
      const heroCard = authView.querySelector('.auth-hero-card');
      const authCard = authView.querySelector('.auth-card');
      animateElementGroup([heroCard, authCard].filter(Boolean), { y: 18, stagger: 0.08, duration: 0.55 });
    }

    // B. Transparency Portal Entrance
    const transparencyHeader = document.querySelector('.transparency-header');
    if (transparencyHeader) {
      animateElementGroup([transparencyHeader], { y: 14, duration: 0.5 });
      const heroStats = document.querySelectorAll('.stat-hero-card');
      animateElementGroup(heroStats, { y: 16, stagger: 0.06, duration: 0.45 });
      animateNumericCounters(document.body);
    }

    // C. Watch Dashboard Role Views Switching (.dashboard-view.active)
    const views = document.querySelectorAll('.dashboard-view');
    const viewObserver = new MutationObserver(mutations => {
      mutations.forEach(m => {
        const target = m.target;
        if (target.classList.contains('active') && target.dataset.animActive !== '1') {
          target.dataset.animActive = '1';
          const header = target.querySelector('.dashboard-header');
          const stats = target.querySelectorAll(':scope > .stats-grid .stat-card');
          const leadCards = Array.from(target.querySelectorAll(':scope > .card')).slice(0, 4);
          animateElementGroup([header, ...stats, ...leadCards].filter(Boolean), {
            y: 14,
            stagger: 0.045,
            duration: 0.42
          });
          animateNumericCounters(target);
          if (typeof window.ScrollTrigger !== 'undefined') {
            setTimeout(() => window.ScrollTrigger.refresh(), 120);
          }
        } else if (!target.classList.contains('active')) {
          target.dataset.animActive = '0';
        }
      });
    });
    views.forEach(v => viewObserver.observe(v, { attributes: true, attributeFilter: ['class'] }));

    // D. ScrollTrigger Reveal for Cards on Transparency & Long Dashboards
    if (typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined') {
      document.querySelectorAll('.ward-rank-row, .eco-news-grid .news-article-card').forEach(el => {
        window.gsap.fromTo(
          el,
          { opacity: 0, y: 14 },
          {
            opacity: 1,
            y: 0,
            duration: 0.42,
            ease: 'power2.out',
            clearProps: 'transform,opacity',
            scrollTrigger: {
              trigger: el,
              start: 'top 92%',
              once: true
            }
          }
        );
      });
    }
  }

  // --------------------------------------------------------------------------
  // 4. Motion-Style Spring Physics (Modals, Tactile Cards & Tab Transitions)
  // --------------------------------------------------------------------------
  function initMotionSpringPhysics() {
    if (prefersReducedMotion()) return;

    // A. Modal Open Spring Entrance
    const modalOverlays = document.querySelectorAll('.modal-overlay');
    const modalObserver = new MutationObserver(mutations => {
      mutations.forEach(m => {
        const overlay = m.target;
        if (!overlay.classList.contains('active')) return;
        const card = overlay.querySelector('.modal-card');
        if (!card) return;

        if (typeof window.gsap !== 'undefined') {
          window.gsap.fromTo(
            card,
            { opacity: 0, scale: 0.95, y: 14 },
            { opacity: 1, scale: 1, y: 0, duration: 0.34, ease: 'back.out(1.4)', clearProps: 'transform,opacity' }
          );
        } else if (typeof card.animate === 'function') {
          card.animate(
            [
              { opacity: 0, transform: 'translateY(14px) scale(0.95)' },
              { opacity: 1, transform: 'translateY(0) scale(1)' }
            ],
            { duration: 300, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fill: 'both' }
          );
        }
      });
    });
    modalOverlays.forEach(ov => modalObserver.observe(ov, { attributes: true, attributeFilter: ['class'] }));

    // B. Tactile Spring Press Micro-Interaction
    document.addEventListener('pointerdown', e => {
      const target = e.target && e.target.closest
        ? e.target.closest('.btn, .role-select-card, .auth-tab, .hero-3d-tab-btn, .reward-card, .eco-product-card')
        : null;
      if (!target || target.disabled) return;
      if (typeof window.gsap !== 'undefined') {
        window.gsap.to(target, { scale: 0.97, duration: 0.1, ease: 'power2.out' });
      }
    });

    const releaseSpring = e => {
      const target = e.target && e.target.closest
        ? e.target.closest('.btn, .role-select-card, .auth-tab, .hero-3d-tab-btn, .reward-card, .eco-product-card')
        : null;
      if (!target) return;
      if (typeof window.gsap !== 'undefined') {
        window.gsap.to(target, { scale: 1, duration: 0.28, ease: 'elastic.out(1, 0.55)', clearProps: 'transform' });
      }
    };
    document.addEventListener('pointerup', releaseSpring);
    document.addEventListener('pointercancel', releaseSpring);
  }

  // --------------------------------------------------------------------------
  // Boot All Animation Engines on DOMContentLoaded
  // --------------------------------------------------------------------------
  document.addEventListener('DOMContentLoaded', () => {
    const updateProgress = initScrollProgressRibbon();
    initLenisSmoothScroll(updateProgress);
    initGsapChoreography();
    initMotionSpringPhysics();
  });
})();
