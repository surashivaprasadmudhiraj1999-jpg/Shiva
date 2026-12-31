(async () => {
  try {
    try { await Promise.race([Promise.all([document.fonts.load('700 40px "Ramabhadra"', 'బి'), document.fonts.load('700 16px "Mukta"')]), new Promise(r => setTimeout(r, 2500))]); } catch { }
    UI.progress(.1); await Game.init(); UI.init(); Setup.init(); UI.progress(.9); let n = 0; const go = setInterval(() => { const r = World.stream(0, 0); UI.progress(.9 + r * .1); if (r > .5 || ++n > 200) { clearInterval(go); $('boot').hidden = true; $('menu').hidden = false; } }, 60); requestAnimationFrame(t => Game.tick(t));
  } catch (e) { console.error(e); $('boot').innerHTML = '<p></p>'; $('boot').firstChild.textContent = 'The game could not start: ' + e.message + '. It needs WebGL 2 and a recent browser.'; }
})();
