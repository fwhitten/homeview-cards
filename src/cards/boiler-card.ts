import { css, html, nothing, type PropertyValues } from 'lit';
import { state } from 'lit/decorators.js';
import { HomeViewCard, type BaseCardConfig } from '../core/base-card';
import type { GridOptions } from '../core/types';
import { BOILER_ENTITY_SCHEMA, MODE_STYLE, type BoilerMode, boilerEntities, boilerMode, boilerRunning, gasBetween, gasDays, tempOf, type BoilerEntities } from '../core/boiler';
import { fixed } from '../core/format';
import { defineElement, registerCard } from '../core/register';
import { actionsSection, appearanceSection, editorFor, layoutSection, type EditorSpec } from '../core/editor';

export interface BoilerCardConfig extends BaseCardConfig, BoilerEntities {
  /** Days of gas use along the bottom (default 14; 0 hides the graph). */
  gas_days?: number;
}

const EDITOR: EditorSpec = {
  schema: () => [
    { name: 'name', selector: { text: {} } },
    {
      name: 'gas_days',
      selector: {
        number: {
          min: 0,
          max: 31,
          step: 1,
          mode: 'box',
          unit_of_measurement: 'days',
        },
      },
    },
    ...BOILER_ENTITY_SCHEMA,
    appearanceSection,
    actionsSection(),
    layoutSection,
  ],
  labels: {
    flow_temp_entity: 'Flow temperature',
    flow_target_entity: 'Flow target',
    return_temp_entity: 'Return temperature',
    flame_entity: 'Flame',
    pump_entity: 'Pump',
    dhw_temp_entity: 'Hot water temperature',
    dhw_target_entity: 'Hot water target',
    dhw_active_entity: 'Hot water active',
    infer_hot_water: 'Assume hot water when the flame is on and no zone is calling',
    zones: 'Heating zones',
    outdoor_entity: 'Outdoor temperature',
    indoor_entity: 'Indoor temperature',
    heating_energy_entity: 'Gas used for heating',
    hot_water_energy_entity: 'Gas used for hot water',
    gas_scale: 'Gas counter scale',
    gas_days: 'Gas graph',
  },
  helpers: {
    tap_action: 'Default: opens the boiler pop-up',
    zones: 'A zone shows Heating while its heat-call entity is on, or its thermostat reports heating',
    heating_energy_entity: 'A gas or energy meter, or a running counter such as PrEnergyCountHc1',
    gas_days: 'Days of gas use along the bottom, from the gas entities below. Default 14; 0 hides it',
    gas_scale: 'Empty: from the unit (Wh, kWh, m³); a counter with no unit is read as Wh. Set it if the totals look wrong, e.g. 0.001 for Wh',
  },
};

/**
 * Boiler: whether it's running and what for, the flow temperature, and gas
 * used by day along the bottom. Tap opens the boiler pop-up with the flow
 * diagram, zones and history.
 */
export class HomeViewBoilerCard extends HomeViewCard<BoilerCardConfig> {
  /** kWh of gas per day, oldest first, today last; NaN where nothing was recorded. */
  @state() private gas: number[] = [];
  /** Gas used today so far, and yesterday up to the same time (kWh). */
  @state() private today?: number;
  @state() private sameYesterday?: number;
  private refresh?: number;

  static getConfigElement() {
    return editorFor(EDITOR);
  }

  static getStubConfig() {
    return {};
  }

  protected validate(config: BoilerCardConfig): void {
    if (!config.flow_temp_entity && !config.flame_entity && !config.zones?.length) {
      throw new Error('Set at least a flow temperature, a flame entity or a heating zone');
    }
  }

  protected popupName(): string {
    return 'boiler';
  }

  protected watched() {
    return boilerEntities(this.config);
  }

  private get hasGas(): boolean {
    return !!(this.config.heating_energy_entity || this.config.hot_water_energy_entity);
  }

  private get days(): number {
    return this.hasGas ? Math.max(0, Math.min(31, Math.round(this.config.gas_days ?? 14))) : 0;
  }

  private get wide(): boolean {
    return this.size === 'w' || this.size === 'l' || this.size === 'slim';
  }

  connectedCallback(): void {
    super.connectedCallback();
    // Today's total grows through the day; the earlier days don't change.
    this.refresh = window.setInterval(() => void this.loadGas(), 5 * 60_000);
    if (this.hasUpdated) void this.loadGas();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearInterval(this.refresh);
  }

  protected firstUpdated(): void {
    void this.loadGas();
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    if (changed.has('config') && changed.get('config')) void this.loadGas();
  }

  private async loadGas(): Promise<void> {
    const hass = this.hass;
    if (!hass || !this.hasGas) {
      this.gas = [];
      this.today = this.sameYesterday = undefined;
      return;
    }
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayAgo = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, d.getHours(), d.getMinutes(), d.getSeconds());
    const [gas, today, same] = await Promise.all([
      this.days ? gasDays(hass, this.config, this.days, now).catch(() => []) : Promise.resolve([]),
      gasBetween(hass, this.config, midnight, now).catch(() => undefined),
      gasBetween(hass, this.config, dayAgo(midnight), dayAgo(now), true).catch(() => undefined),
    ]);
    // Today's bar uses the up-to-the-minute total, not the last full hour.
    if (gas.length && today != null) gas[gas.length - 1] = today;
    this.gas = gas;
    this.today = today;
    this.sameYesterday = same;
  }

  /** Running: a filled pill with the live flame. Otherwise the mode in plain text. */
  private status(running: boolean, label: string, mode: BoilerMode) {
    const s = MODE_STYLE[running && (mode === 'idle' || mode === 'overrun') ? 'heating' : mode];
    const hot = mode === 'hot_water';
    if (!running) {
      return html`<div class="status off" style="color:${s.text}"><span class="dot"></span>${label}</div>`;
    }
    return html`<div class="status on" style="background:${s.color};color:${s.ink}">
      <ha-icon class="anim ${hot ? 'drip' : 'flick'}" .icon=${hot ? 'mdi:water' : 'mdi:fire'}></ha-icon>${label}
    </div>`;
  }

  /** The label's icon. On 1×1 tiles it carries the state: lit and moving while running. */
  private icon(running: boolean, mode: BoilerMode) {
    if (this.size !== 's') return html`<ha-icon icon="mdi:water-boiler"></ha-icon>`;
    const hot = mode === 'hot_water';
    if (running) {
      const color = hot ? MODE_STYLE.hot_water.color : MODE_STYLE.heating.color;
      return html`<ha-icon class="anim ${hot ? 'drip' : 'flick'}" .icon=${hot ? 'mdi:water' : 'mdi:fire'} style="color:${color}"></ha-icon>`;
    }
    if (mode === 'idle') return html`<ha-icon icon="mdi:water-boiler" style="color:var(--_ink3)"></ha-icon>`;
    return html`<ha-icon .icon=${MODE_STYLE[mode].icon} style="color:${MODE_STYLE[mode].text}"></ha-icon>`;
  }

  /** Today's gas against yesterday at the same time: down is good. */
  private versus() {
    const today = this.today;
    const same = this.sameYesterday;
    const vs = this.wide ? 'vs this time yesterday' : 'vs yesterday';
    if (today == null || !same) return html`<div class="ctx">${today == null ? 'Gas today' : 'used today'}</div>`;
    const delta = ((today - same) / same) * 100;
    return html`<div class="ctx" style="color:${delta <= 0 ? 'var(--_energy-ink)' : 'var(--hv-c-notice)'}">
      ${delta <= 0 ? '↓' : '↑'} ${Math.abs(Math.round(delta))}% ${vs}
    </div>`;
  }

  /** Flow, return and ΔT (and hot water on large tiles), for tall tiles. */
  private temps() {
    const hass = this.hass!;
    const c = this.config;
    const flow = tempOf(hass, c.flow_temp_entity);
    const ret = tempOf(hass, c.return_temp_entity);
    const dhw = tempOf(hass, c.dhw_temp_entity);
    const deg = (v: number | undefined) => (v != null ? `${Math.round(v)}°` : '—');
    const items: Array<[string, string]> = [];
    if (c.flow_temp_entity) items.push([deg(flow), 'Flow']);
    if (c.return_temp_entity) items.push([deg(ret), 'Return']);
    if (flow != null && ret != null) items.push([`${fixed(hass, flow - ret, 0)}°`, 'ΔT']);
    if (c.dhw_temp_entity && (this.size === 'l' || items.length < 3)) items.push([deg(dhw), 'Hot water']);
    if (!items.length) return nothing;
    return html`<div class="temps">${items.map(([v, label]) => html`<div class="stat"><b>${v}</b><div>${label}</div></div>`)}</div>`;
  }

  private graph() {
    if (!this.days) return nothing;
    const hass = this.hass!;
    const n = this.days;
    const values = this.gas.length === n ? this.gas : Array.from({ length: n }, () => NaN);
    const known = values.filter((v) => !Number.isNaN(v));
    const max = Math.max(0.1, ...known);
    const total = known.reduce((a, v) => a + v, 0);
    const first = new Date();
    first.setDate(first.getDate() - n + 1);
    const day = new Intl.DateTimeFormat(hass.locale.language, { day: 'numeric', month: 'short' });
    const kwh = `${fixed(hass, total, total >= 100 ? 0 : 1)} kWh`;
    return html`<div class="gas" role="img" aria-label=${known.length ? `${kwh} of gas in ${n} days` : 'Gas use not recorded yet'}>
      <div class="gbars">${values.map((v, i) => {
        const missing = Number.isNaN(v);
        const h = missing ? 4 : Math.max(4, (v / max) * 100);
        return html`<div class=${missing ? 'none' : i === n - 1 ? 'now' : ''} style="height:${h}%"></div>`;
      })}</div>
      ${this.size === 's'
        ? nothing
        : html`<div class="gaxis">
            <span>${day.format(first)}${this.size === 't' ? nothing : html`<b class="gt">${known.length ? kwh : '—'} in ${n} days</b>`}</span>
            <span>Today</span>
          </div>`}
    </div>`;
  }

  /** Without gas entities: the flow (or hot water) temperature, as before. */
  private flowReading(mode: BoilerMode) {
    const hass = this.hass!;
    const hot = mode === 'hot_water';
    const flow = tempOf(hass, this.config.flow_temp_entity);
    const ret = tempOf(hass, this.config.return_temp_entity);
    const dhwTarget = tempOf(hass, this.config.dhw_target_entity);
    const big = hot ? tempOf(hass, this.config.dhw_temp_entity) : flow;
    const unit = hot ? (dhwTarget != null ? `of ${Math.round(dhwTarget)}°` : 'hot water') : 'flow';
    const line = hot ? 'Heating water' : flow != null && ret != null ? `Return ${Math.round(ret)}° · ΔT ${fixed(hass, flow - ret, 0)}°` : '';
    return html`<div>
      <div class="reading"><span class="value">${big != null ? `${Math.round(big)}°` : '—'}</span><span class="sub">${unit}</span></div>
      <div class="sub small">${line}</div>
    </div>`;
  }

  render() {
    if (!this.hass) return nothing;
    const mode = boilerMode(this.hass, this.config);
    const running = boilerRunning(this.hass, this.config);
    // The flame can be on with no zone or hot water signal to say what for.
    const label = running ? (mode === 'idle' || mode === 'overrun' ? 'Running' : MODE_STYLE[mode].label) : mode === 'idle' ? 'Off' : MODE_STYLE[mode].label;
    const name = this.config.name ?? 'Boiler';
    const eyebrow = html`<div class="eyebrow">${this.icon(running, mode)}<span>${name}</span></div>`;
    const status = this.size === 's' ? nothing : this.status(running, label, mode);
    const lang = this.hass.locale.language;
    const aria = `${name}, ${running ? 'running' : 'not running'}, ${label}${this.today != null ? `, ${fixed(this.hass, this.today, 1)} kilowatt hours of gas today` : ''}`;

    if (!this.hasGas) {
      return html`<ha-card class="tile clickable" tabindex="0" role="button" aria-label=${aria}>
        <div class="in"><div class="nhead">${eyebrow}${status}</div>${this.flowReading(mode)}</div>
      </ha-card>`;
    }

    const today = this.today;
    const digits = today != null && today >= 100 ? 0 : 1;
    const value = html`<div class="val ${this.size === 'l' ? 'xl' : this.size === 's' ? 'sm' : ''}">${today != null ? new Intl.NumberFormat(lang, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(today) : '—'}<span class="u">kWh</span></div>`;
    const tall = this.size === 't' || this.size === 'l';
    const head = this.wide
      ? html`<div class="whead">
          <div class="wl">${eyebrow}${status}</div>
          <div class="wr">${value}${this.versus()}</div>
        </div>`
      : html`<div class="nhead">${eyebrow}${status}${value}${this.versus()}</div>`;
    return html`
      <ha-card class="tile clickable" tabindex="0" role="button" aria-label=${aria}>
        <div class="in graphed">${head}${tall ? this.temps() : nothing}${this.graph()}</div>
      </ha-card>
    `;
  }

  getGridOptions(): GridOptions {
    return { columns: 6, rows: 3, min_columns: 6, min_rows: 3 };
  }

  getCardSize(): number {
    return 3;
  }

  static styles = [
    ...HomeViewCard.styles,
    css`
      :host {
        --_gas: var(--hv-c-gas, #ffb340);
        --_gas-past: var(--hv-c-gas-past, rgba(255, 179, 64, 0.6));
      }
      .in.graphed {
        justify-content: flex-start;
        gap: 0;
      }
      .nhead {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
      }
      .whead {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
      }
      .wl {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 10px;
        min-width: 0;
      }
      .wr {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 4px;
        min-width: 0;
      }
      .top {
        max-width: 100%;
      }
      .status {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        box-sizing: border-box;
        font-size: 16px;
        font-weight: 600;
        white-space: nowrap;
        --mdc-icon-size: 18px;
      }
      .status.on {
        padding: 0 12px 0 9px;
        border-radius: 999px;
      }
      .status.off .dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: currentColor;
        opacity: 0.55;
      }
      .reading {
        display: flex;
        align-items: baseline;
        gap: 6px;
      }
      .val {
        font-size: 52px;
        font-weight: 600;
        letter-spacing: -0.02em;
        line-height: 1;
        white-space: nowrap;
      }
      .val.xl {
        font-size: 64px;
      }
      .val.sm {
        font-size: 40px;
      }
      .u {
        font-size: 0.38em;
        font-weight: 600;
        letter-spacing: 0;
        color: var(--_ink2);
        margin-left: 4px;
      }
      .ctx {
        max-width: 100%;
        font-size: 15px;
        font-weight: 600;
        color: var(--_ink2);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .nhead .ctx {
        margin-top: -2px;
      }
      .temps {
        display: flex;
        gap: 22px;
        padding-top: 14px;
      }
      .stat b {
        font-size: 22px;
        font-weight: 600;
        white-space: nowrap;
      }
      .stat div {
        font-size: 13px;
        font-weight: 600;
        color: var(--_ink3);
        margin-top: 2px;
        white-space: nowrap;
      }
      .small {
        font-size: 16px;
      }
      .gas {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding-top: 12px;
      }
      :host([size='l']) .gas {
        padding-top: 18px;
      }
      .gbars {
        flex: 1;
        min-height: 18px;
        display: flex;
        align-items: flex-end;
        gap: 3px;
      }
      :host([size='s']) .gbars,
      :host([size='t']) .gbars {
        gap: 2px;
      }
      .gbars div {
        flex: 1;
        border-radius: 3px;
        background: var(--_gas-past);
      }
      .gbars div.now {
        background: var(--_gas);
      }
      .gbars div.none {
        background: var(--_track);
      }
      .gaxis {
        display: flex;
        justify-content: space-between;
        font-size: 13px;
        font-weight: 600;
        color: var(--_ink3);
        white-space: nowrap;
      }
      .gt {
        margin-left: 8px;
        color: var(--_ink2);
        font-weight: 600;
      }
      .flick {
        animation: flick 1.4s ease-in-out infinite;
      }
      .drip {
        animation: drip 1.6s ease-in-out infinite;
      }
      @keyframes flick {
        40% {
          transform: scale(1.08) translateY(-1px);
        }
        70% {
          transform: scale(0.96);
        }
      }
      @keyframes drip {
        50% {
          transform: translateY(1.5px);
        }
      }
    `,
  ];
}

defineElement('homeview-boiler-card', HomeViewBoilerCard);
registerCard({
  type: 'homeview-boiler-card',
  name: 'HomeView Boiler',
  description: 'Whether the boiler is running, its flow temperature and gas used by day. Tap for the flow diagram, zones and history.',
  docs: 'boiler',
});
