// Everything on the page that isn't the compiler: the nail, the kit and the blood.
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  // The nail hangs off the wordmark and its point follows the scroll.
  const nail = $("nail"), shaft = $("shaft"), oxide = $("oxide");
  let headTop = 0, skin = 0, deepest = 0;
  function measure() {
    const at = el => el.getBoundingClientRect().top + scrollY;
    headTop = at($("mark"));
    skin = at($("cut"));
    const blood = $("blood");
    deepest = at(blood) + Math.min(blood.offsetHeight*.3,340);
    nail.style.top = headTop+"px";
    nail.style.height = deepest-headTop+"px";
    // Clean steel in the air, solid rust by the dermis.
    const total = deepest-headTop, from = skin-headTop, to = at($("playground"))-headTop;
    oxide.style.height = total+"px";
    const fade = "linear-gradient(transparent "+from+"px,#000 "+to+"px)";
    oxide.style.maskImage = oxide.style.webkitMaskImage = fade;
    drive();
  }
  function drive() {
    const start = skin + innerHeight*.12;
    const span = Math.max(1,document.documentElement.scrollHeight - innerHeight);
    const point = Math.max(start,Math.min(deepest,scrollY + innerHeight*(.62+.3*Math.min(1,scrollY/span))));
    shaft.style.height = point - headTop - shaft.offsetTop + "px";
  }
  const seed = n => () => (n = n*16807 % 2147483647)/2147483647;
  const rnd = seed(1928);
  let flakes = "";
  for (let i=0;i<46;i++) {
    const x = rnd()*100, y = rnd()*900, r = 3+rnd()*13, pts = [];
    for (let k=0;k<7;k++) {
      const a = k/7*6.283, d = r*(.6+rnd()*.7);
      pts.push((x+Math.cos(a)*d).toFixed(1)+" "+(y+Math.sin(a)*d*1.5).toFixed(1));
    }
    flakes += '<path d="M'+pts.join("L")+'Z" fill="'+["#6b2610","#d9743a","#8a3517","#f0a35e"][i%4]+'"/>';
  }
  $("flakes").style.backgroundImage = 'url("data:image/svg+xml,'+encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 900">'+flakes+"</svg>")+'")';
  addEventListener("scroll",drive,{passive:true});
  addEventListener("resize",measure);
  new ResizeObserver(measure).observe(document.body);
  $("cap").onclick = () => {
    if (!calm.matches) $("mark").parentElement.animate(
      [{transform:"none"},{transform:"translateY(9px)"},{transform:"translateY(-3px)"},{transform:"none"}],{duration:260});
    $("cut").scrollIntoView({behavior:calm.matches ? "auto" : "smooth"});
  };

  // Syringe: the same thing the CLI does, using the real compiler.
  const serum = $("serum"), barrel = {left:256,right:808};
  let ticks = "";
  for (let i=1;i<20;i++) ticks += "M"+(barrel.right-i*26.3)+" 30v"+(i%5 ? 18 : 34);
  $("ticks").setAttribute("d",ticks);
  function inject() {
    const n = Number(serum.value), x = barrel.right - 26 - n/100*(barrel.right-barrel.left-52);
    $("plunger").setAttribute("transform","translate("+(x-8)+" 0)");
    $("plunger").firstElementChild.setAttribute("x",-(x-60)*.55-150);
    $("plunger").firstElementChild.setAttribute("width",(x-60)*.55+162);
    $("plunger").lastElementChild.setAttribute("x",-(x-60)*.55-172);
    $("bung").setAttribute("x",x-26);
    $("fill").setAttribute("x",x);
    $("fill").setAttribute("width",Math.max(0,barrel.right-x));
    const {output} = Tetnus.compile("Dose serum = "+n+"; Console.WriteLine(serum * 2);");
    $("injected").textContent = "$ node tetnus syringe examples/syringe.tet serum="+n+"\n"+output.join("\n");
  }
  serum.oninput = inject;
  inject();

  const pkg = $("pkg");
  pkg.oninput = () => {
    const name = pkg.value.trim();
    $("refused").textContent = "$ node tetnus vaccine"+(name ? " "+name : "")+"\n"+(name ?
      name+": injection refused. Tetnus is immune to dependencies." :
      "0 packages installed. 0 vulnerabilities. You may feel a slight pinch.");
  };
  pkg.oninput();

  for (let i=0;i<16;i++) {
    const cell = document.createElement("i"), t = 26+rnd()*30;
    for (const [k,v] of [["--d",50+rnd()*110+"px"],["--y",rnd()*96+"%"],["--t",t+"s"],["--o",-rnd()*t+"s"],["--x",rnd()*96+"%"]])
      cell.style.setProperty(k,v);
    $("stream").append(cell);
  }
  document.fonts?.ready.then(measure);
  measure();
})();
