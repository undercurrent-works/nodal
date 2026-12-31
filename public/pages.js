// Shared by /developers and /add-your-dex: the theme switch and the copy buttons.
(function(){var r=document.documentElement,b=document.getElementById('theme');
var S='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',M='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>';
function p(){b.innerHTML=r.dataset.theme==='light'?M:S}
b.onclick=function(){r.dataset.theme=r.dataset.theme==='light'?'dark':'light';try{localStorage.setItem('theme',r.dataset.theme)}catch(e){}p()};p()})();
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-copy]');if(!b)return;var t=document.getElementById(b.dataset.copy).textContent,o=b.dataset.label||(b.dataset.label=b.textContent);
  var said=function(x){b.textContent=x;setTimeout(function(){b.textContent=o},1500)};
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).then(function(){said('Copied')},function(){said('Select the text and copy it')});else said('Select the text and copy it')});
