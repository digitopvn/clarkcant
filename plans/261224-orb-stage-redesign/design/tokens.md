# Stage visual tokens

Names are the mockup names; map them onto `--cc-*` roles in `packages/design-tokens`.

| Token | Dark | Light |
| --- | --- | --- |
| `--bg` | `#07080C` | `#F3F2EE` |
| `--glow` | `rgba(142,108,255,.18)` | `rgba(124,92,255,.13)` |
| `--glow2` | `rgba(130,244,255,.06)` | `rgba(80,180,255,.10)` |
| `--sf` | `#11131A` | `#FFFFFF` |
| `--sf2` | `#171A23` | `#F8F7F4` |
| `--sf3` | `#1F232E` | `#EEECE7` |
| `--ln` | `rgba(255,255,255,.075)` | `rgba(22,20,34,.085)` |
| `--ln2` | `rgba(255,255,255,.15)` | `rgba(22,20,34,.17)` |
| `--tx` | `#EEEEF3` | `#15141B` |
| `--mu` | `#A9ACB8` | `#54566A` |
| `--fa` | `#8C909D` | `#686A79` |
| `--ac` | `#C6B8FF` | `#5A46DF` |
| `--pb` | `#E3DBFF` | `#5A46DF` |
| `--pt` | `#140F2A` | `#FFFFFF` |
| `--chip` | `rgba(255,255,255,.055)` | `rgba(22,20,34,.045)` |
| `--dg` | `#FFB2B2` | `#A3242D` |
| `--dgb` | `rgba(255,90,90,.13)` | `rgba(214,48,58,.09)` |
| `--ok` | `#8CE5B0` | `#1C7646` |
| `--okb` | `rgba(80,220,140,.10)` | `rgba(28,118,70,.09)` |
| `--del` | `#FF9F9F` | `#B0261E` |
| `--delb` | `rgba(255,90,90,.09)` | `rgba(214,48,58,.07)` |
| `--hl` | `rgba(198,184,255,.12)` | `rgba(90,70,223,.08)` |
| `--sh` | `0 1px 0 rgba(255,255,255,.05) inset,0 30px 60px -20px rgba(0,0,0,.7)` | `0 1px 2px rgba(22,20,34,.05),0 24px 48px -20px rgba(22,20,34,.22)` |
| `--aura` | `.85` | `.5` |
| `--odrop` | `0 0 0 transparent` | `0 28px 56px -16px rgba(80,56,210,.55)` |

Fonts: Plus Jakarta Sans (body), JetBrains Mono (code). Radius: cards 22px, panels 26px, controls 10 to 14px, pills 999px.

## Orb layers (bottom to top)

```css
.oa,.ob,.obw,.obd,.ob2,.oc,.os,.or,.ok,.rg,.st{position:absolute;border-radius:50%;display:block;pointer-events:none}
.oa{inset:-46%;background:radial-gradient(circle,rgba(142,108,255,.6),rgba(130,244,255,.18) 40%,transparent 66%);filter:blur(22px);opacity:var(--aura);animation:br 7s ease-in-out infinite}
.ob{inset:0;background:radial-gradient(circle at 46% 40%,#241A55,#0E0B26 52%,#030409 92%);box-shadow:inset -3px -5px 12px rgba(130,244,255,.28),inset 0 12px 28px rgba(255,255,255,.06),var(--odrop)}
.obw{inset:0;overflow:hidden;transform:rotate(-20deg);-webkit-mask:radial-gradient(ellipse 74% 20% at 50% 50%,#000 25%,transparent 75%);mask:radial-gradient(ellipse 74% 20% at 50% 50%,#000 25%,transparent 75%);mix-blend-mode:screen}
.ob2{transform:rotate(-4deg);opacity:.7;-webkit-mask:radial-gradient(ellipse 66% 9% at 50% 64%,#000 20%,transparent 75%);mask:radial-gradient(ellipse 66% 9% at 50% 64%,#000 20%,transparent 75%)}
.obd{inset:-30%;background:conic-gradient(from 0deg,#FFD86B,#82F4FF,#8E6CFF,#FF7BFF,#FFD86B);filter:blur(7px);animation:sp 12s linear infinite}
.ob2 .obd{animation-duration:8s;animation-direction:reverse;filter:blur(4px)}
.oc{inset:41% 39% 39% 39%;background:radial-gradient(circle,#fff,rgba(255,216,107,.55) 45%,transparent 72%);filter:blur(2px);mix-blend-mode:screen;animation:br 4.5s ease-in-out infinite}
.ok{inset:58% 14% 3% 14%;background:radial-gradient(ellipse at 50% 100%,rgba(130,244,255,.55),rgba(142,108,255,.25) 45%,transparent 72%);filter:blur(5px);mix-blend-mode:screen}
.os{inset:6% 22% 58% 16%;background:radial-gradient(ellipse 7% 4% at 36% 50%,rgba(255,255,255,.85),transparent),radial-gradient(ellipse at 45% 50%,rgba(255,255,255,.32),transparent 68%);transform:rotate(-22deg)}
.or{inset:0;box-shadow:inset 0 0 0 1.5px rgba(197,169,255,.4),inset 0 0 22px rgba(197,169,255,.22)}
.rg{inset:-12%;border:1.5px solid var(--ac);opacity:.18;animation:rp 2.6s ease-out infinite}
.st{inset:-16%;border:1px dashed var(--ln2);animation:sp 5s linear infinite}
.st b{position:absolute;left:50%;top:-5px;width:9px;height:9px;margin-left:-4.5px;border-radius:50%;background:#82F4FF;box-shadow:0 0 14px #82F4FF}
.eq{position:absolute;left:-1.5px;bottom:0;width:3px;border-radius:3px;background:var(--ac);transform-origin:bottom;animation:eq .9s ease-in-out infinite alternate}
.o-s .oa{filter:blur(8px)}.o-s .obd{filter:blur(2px)}.o-s .ok{filter:blur(2px)}.o-s .or{box-shadow:inset 0 0 0 1px rgba(197,169,255,.38)}
.o-m .obw,.o-m .oc,.o-m .ok{filter:grayscale(1) brightness(.55)}.o-m .oa{opacity:.15;animation:none}
.o-off .obw,.o-off .oc,.o-off .oa,.o-off .ok{display:none}.o-off .ob{background:radial-gradient(circle at 40% 35%,#4A4D5A,#1C1E26 70%)}
@keyframes sp{to{transform:rotate(360deg)}}@keyframes br{50%{transform:scale(1.07);opacity:.7}}@keyframes bl{50%{opacity:0}}
@keyframes rp{0%{transform:scale(.9);opacity:.6}100%{transform:scale(1.5);opacity:0}}@keyframes eq{from{transform:scaleY(.3)}to{transform:scaleY(1)}}
@media (prefers-reduced-motion:reduce){.oa,.obd,.oc,.rg,.st,.eq,.cr{animation:none}}
```
