import type { CSSProperties } from "react";
import { avatarOf, displayName, policyOf, STEPS, useOnboarding } from "../../lib/onboarding";
import { useWarpPhase } from "../../lib/warp";
import { ONBOARDING_APPS } from "./app-logos";

/**
 * The onboarding scene (owner's Onboarding design): your agent is a moon
 * orbiting your planet ("You"). The camera starts close on the moon, pulls
 * back to show its app moons, then out to the whole system. How much the
 * agent may do alone sets its orbit: acting on its own keeps it close.
 * The launch zooms into the moon while the light-speed warp plays.
 */
const PLANET = [400, 560] as const;
const MOON_ANGLE = (-38 * Math.PI) / 180;
const TEAM = [
  [120, 120, 14],
  [920, 70, 10],
  [1020, 607, 16],
  [770, 907, 12],
  [195, 882, 11],
] as const;

export function OrbitScene() {
  const { step, name, avatar, policy, apps } = useOnboarding();
  const warp = useWarpPhase();
  const jumping = warp === "launch" || warp === "dark" || warp === "handoff";
  const stepIndex = STEPS.indexOf(step);
  const colours = avatarOf(avatar);
  const orbit = policyOf(policy).orbit;
  const moon = [PLANET[0] + orbit * Math.cos(MOON_ANGLE), PLANET[1] + orbit * Math.sin(MOON_ANGLE)] as const;

  // Camera per step: [scale, stage point, where it shows on screen (stage units)].
  const cameras = [
    [7.5, moon, [540, 430]],
    [3.4, moon, [560, 450]],
    [0.8, [520, 470], [500, 450]],
  ] as const;
  const [scale, at, to] = jumping ? ([9, moon, [540, 430]] as const) : cameras[stepIndex]!;
  const label = `${displayName(name)}, your agent, as a moon orbiting your planet`;

  const rootStyle = {
    "--c": colours.tint,
    "--mc": colours.moon,
    "--mx": `${moon[0].toFixed(1)}px`,
    "--my": `${moon[1].toFixed(1)}px`,
    "--or": `${orbit}px`,
  } as CSSProperties;
  const camStyle = {
    "--tx": `${(to[0] - scale * at[0]).toFixed(1)}px`,
    "--ty": `${(to[1] - scale * at[1]).toFixed(1)}px`,
    "--s": scale,
  } as CSSProperties;

  return (
    <div className="ob-root" data-step={stepIndex} data-phase={jumping ? "jump" : "idle"} style={rootStyle} role="img" aria-label={label}>
      <div className="ob-sky" />
      <div className="ob-stars1" />
      <div className="ob-stars2" />
      <div className="ob-stars3" />
      <div className="ob-cam" style={camStyle}>
        <div className="ob-stage">
          <svg className="ob-lines" width="980" height="900" aria-hidden>
            <g className="ob-team" stroke="#ffffff" strokeOpacity=".07" strokeWidth="1">
              {TEAM.map(([x, y]) => (
                <line key={`${x}-${y}`} x1={PLANET[0]} y1={PLANET[1]} x2={x} y2={y} />
              ))}
            </g>
            <circle className="ob-orbit" cx={PLANET[0]} cy={PLANET[1]} />
          </svg>
          <div className="ob-team">
            {TEAM.map(([x, y, size]) => (
              <i key={`${x}-${y}`} className="ob-body" style={{ left: x, top: y, "--b": `${size}px` } as CSSProperties} />
            ))}
          </div>
          <div className="ob-planet">
            <div className="ob-ring ob-ring-back" />
            <div className="ob-ball">
              <div className="ob-bands" />
              <div className="ob-planet-lit" />
            </div>
            <div className="ob-ring ob-ring-front" />
          </div>
          <div className="ob-moon">
            <div className="ob-mball">
              <div className="ob-mtex" />
              <div className="ob-mlit" />
            </div>
            <i className="ob-aline" />
            <div className="ob-aring">
              {ONBOARDING_APPS.map(({ toolkit, Logo }, i) => (
                <div key={toolkit} className="ob-slot" data-on={apps[toolkit] === "done"} style={{ "--a": `${i * 60}deg` } as CSSProperties}>
                  <span className="ob-amoon">
                    <b>
                      <Logo />
                    </b>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="ob-labels" aria-hidden>
          <span className="ob-label ob-label-you" style={{ "--x": `${PLANET[0]}px`, "--y": `${PLANET[1]}px`, "--rad": "120px" } as CSSProperties}>
            You
          </span>
          <span className="ob-label ob-label-moon" style={{ "--x": "var(--mx)", "--y": "var(--my)", "--rad": "20px" } as CSSProperties}>
            {displayName(name)}
          </span>
        </div>
      </div>
      <div className="ob-veil" />
    </div>
  );
}
