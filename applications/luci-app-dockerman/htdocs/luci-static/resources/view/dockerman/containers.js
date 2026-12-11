'use strict';
'require form';
'require fs';
'require poll';
'require ui';
'require dockerman.common as dm2';

/*
Copyright 2026
Docker manager JS for Luci by Paul Donald <newtwen+github@gmail.com>
Based on Docker Lua by lisaac <https://github.com/lisaac/luci-app-dockerman>
LICENSE: GPLv2.0

卡片式界面重做版：每台容器一张卡片，状态徽章 + 信息网格 + 分组操作按钮。
功能与原版完全一致（查看/编辑/启停/重启/强杀/导出/删除/强制删除、端口链接、网络链接、输出框、10秒轮询）。
样式统一从 common.js 的共享样式加载，不在本页重复定义。
*/

return dm2.dv.extend({
	load() {
		return Promise.all([
			dm2.container_list({query: {all: true}}),
			dm2.image_list({query: {all: true}}),
			dm2.network_list({query: {all: true}}),
		]);
	},

	render([containers, images, networks]) {
		if (containers?.code !== 200) {
			return E('div', {}, [ containers?.body?.message ]);
		}

		const view = this;
		let container_list = containers.body;
		let network_list = networks.body;
		let image_list = images.body;
		let pollPending = null;

		// 标题（Docker 官方台标 + 说明，样式来自共享 CSS）
		const root = E('div', { 'class': 'dm-page' });
		root.appendChild(E('h2', { 'class': 'dm-title' }, [
			dm2.dockerLogo(30), _('Docker - Containers'),
		]));
		root.appendChild(E('p', { 'class': 'dm-descr' },
			_('This page displays all docker Containers that have been created on the connected docker host.') + ' ' +
			_('Note: docker provides no container import facility.')));

		// 顶部统计卡
		const statsBox = E('div', { 'class': 'dm-stats' });
		root.appendChild(statsBox);

		// 工具栏：新建 + 清理
		const toolbar = E('div', { 'class': 'dm-toolbar' });
		const addBtn = E('button', {
			'class': 'cbi-button cbi-button-positive',
			'title': dm2.ActionTypes['create'].i18n,
			'click': () => { window.location.href = `${view.dockerman_url}/container_new`; },
		}, [ `+ ${dm2.ActionTypes['create'].e}` ]);
		const pruneBtn = E('button', {
			'class': 'cbi-button cbi-button-negative',
			'title': dm2.ActionTypes['prune'].i18n,
			'click': () => view.handleXHRTransfer({
				q_params: {},
				commandCPath: '/containers/prune',
				commandDPath: '/containers/prune',
				commandTitle: dm2.ActionTypes['prune'].i18n,
				onUpdate: (msg) => {
					try {
						if (msg.error)
							ui.addTimeLimitedNotification(dm2.ActionTypes['prune'].i18n, msg.error, 7000, 'error');
						view.insertOutput(JSON.stringify(msg, null, 2) + '\n');
					} catch { }
				},
				noFileUpload: true,
			}),
		}, [ dm2.ActionTypes['prune'].e ]);
		toolbar.appendChild(addBtn);
		toolbar.appendChild(pruneBtn);
		root.appendChild(toolbar);

		// 卡片列表
		const cardList = E('div', { 'class': 'dm-cards' });
		root.appendChild(cardList);

		// 操作输出框（原样保留功能）
		root.appendChild(this.insertOutputFrame(null, null));

		const calculateTotals = () => ({
			running_total: Array.isArray(container_list) ? container_list.filter(c => c?.State === 'running').length : 0,
			paused_total: Array.isArray(container_list) ? container_list.filter(c => c?.State === 'paused').length : 0,
			stopped_total: Array.isArray(container_list) ? container_list.filter(c => ['exited', 'created', 'dead'].includes(c?.State)).length : 0,
		});

		const stat = (cls, num, label) => E('div', { 'class': `dm-stat ${cls}` }, [
			E('b', {}, String(num)), E('span', {}, label),
		]);

		const renderStats = () => {
			const t = calculateTotals();
			statsBox.innerHTML = '';
			statsBox.appendChild(stat('', container_list.length, _('Total')));
			statsBox.appendChild(stat('run', t.running_total, _('Running')));
			statsBox.appendChild(stat('pause', t.paused_total, _('Paused')));
			statsBox.appendChild(stat('stop', t.stopped_total, _('Stopped')));
		};

		const renderCards = () => {
			cardList.innerHTML = '';
			if (!Array.isArray(container_list) || container_list.length === 0) {
				cardList.appendChild(E('div', { 'class': 'dm-empty' }, _('No containers')));
				return;
			}
			for (const cont of container_list) {
				cardList.appendChild(view.buildCard(cont, image_list, network_list));
			}
		};

		const refresh = () => {
			if (pollPending) return pollPending;
			pollPending = view.load().then(([containers2, images2, networks2]) => {
				image_list = images2.body;
				container_list = containers2.body;
				network_list = networks2.body;
				renderStats();
				renderCards();
			}).catch((err) => { console.warn(err) }).finally(() => { pollPending = null });
			return pollPending;
		};

		poll.add(L.bind(() => { refresh(); }, this), 10);

		renderStats();
		renderCards();
		return root;
	},

	statusBadge(state) {
		// 用 LuCI 标准 _() 翻译：有翻译包显示中文，无则显示英文原词（多语言环境不会出现中文硬编码）
		let cls;
		switch (state) {
			case 'running':                       cls = 'run';   break;
			case 'paused':                        cls = 'pause'; break;
			case 'restarting':                    cls = 'pause'; break;
			case 'exited':
			case 'created':
			case 'dead':                          cls = 'stop';  break;
			default:                              cls = 'other';
		}
		const text = state ? _(state) : _('Unknown');
		return E('span', { 'class': `dm-badge ${cls}`, 'title': state || '' }, [ text ]);
	},

	buildCard(cont, image_list, network_list) {
		const view = this;
		const names = Array.isArray(cont?.Names) ? cont.Names : [];
		const name = names.map(n => (typeof n === 'string' ? n.substring(1) : '')).filter(Boolean).join(', ')
			|| (cont?.Id || '').substring(0, 12);
		const imageName = this.getImageFirstTag(image_list, cont.ImageID);
		const shortId = (cont?.Id || '').substring(0, 12);
		const created = this.buildTimeString(cont?.Created) || '';
		const kv = (label, val, full) => E('div', { 'class': full ? 'full' : '' }, [
			E('span', { 'class': 'k' }, label + ': '), val,
		]);

		return E('div', { 'class': 'dm-card' }, [
			E('div', { 'class': 'dm-card-head' }, [
				E('a', {
					'class': 'dm-card-title',
					href: `container/${cont.Id}`,
					title: dm2.ActionTypes['edit'].i18n,
				}, [ name ]),
				this.statusBadge(cont.State),
			]),
			E('div', { 'class': 'dm-card-body' }, [
				kv(_('Image'), imageName, true),
				kv('ID', shortId, false),
				kv(_('Created'), created, false),
				kv(_('Ports'), this.buildPortLinks(cont.Ports), true),
				kv(_('Networks'), this.parseNetworkLinksForContainer(network_list, cont?.NetworkSettings?.Networks || {}, true), true),
			]),
			E('div', { 'class': 'dm-card-actions' }, view.buildCardActions(cont)),
		]);
	},

	buildCardActions(cont) {
		const view = this;
		const isRunning = cont?.State === 'running';
		const isRestarting = cont?.State === 'restarting';
		const isPaused = cont?.State === 'paused';
		const active = isRunning || isPaused || isRestarting;

		const btn = (cls, title, label, click, disabled, important) => E('button', {
			'class': `cbi-button ${cls || ''}${important ? ' important' : ''}`,
			'title': title,
			'click': click,
			...(disabled ? { 'disabled': true } : {}),
		}, [ label ]);

		return [
			btn('', dm2.ActionTypes['inspect'].i18n, dm2.ActionTypes['inspect'].e,
				() => view.executeDockerAction(dm2.container_inspect, {id: cont.Id}, dm2.ActionTypes['inspect'].i18n, {showOutput: true, showSuccess: false})),

			btn('cbi-button-positive', _('Edit this container'), dm2.ActionTypes['edit'].e,
				() => { window.location.href = `${view.dockerman_url}/container/${cont?.Id}`; }),

			isRunning
				? btn('cbi-button-neutral', _('Pause this container'), dm2.Types['container'].sub['pause'].e,
					() => view.executeDockerAction(dm2.container_pause, {id: cont.Id}, dm2.Types['container'].sub['pause'].i18n, {showOutput: true, showSuccess: false}))
				: isPaused
					? btn('cbi-button-positive', _('Unpause this container'), dm2.Types['container'].sub['unpause'].e,
						() => view.executeDockerAction(dm2.container_unpause, {id: cont.Id}, dm2.Types['container'].sub['unpause'].i18n, {showOutput: true, showSuccess: false}))
					: btn('cbi-button-positive', _('Start this container'), dm2.Types['container'].sub['start'].e,
						() => view.executeDockerAction(dm2.container_start, {id: cont.Id}, dm2.Types['container'].sub['start'].i18n, {showOutput: true, showSuccess: false})),

			btn('cbi-button-neutral', _('Restart this container'), dm2.Types['container'].sub['restart'].e,
				() => view.executeDockerAction(dm2.container_restart, {id: cont.Id}, _('Restart'), {showOutput: true, showSuccess: false})),

			btn('cbi-button-neutral', _('Stop this container'), dm2.Types['container'].sub['stop'].e,
				() => view.executeDockerAction(dm2.container_stop, {id: cont.Id}, dm2.Types['container'].sub['stop'].i18n, {showOutput: true, showSuccess: false}), !active),

			btn('cbi-button-negative', _('Kill this container'), dm2.Types['container'].sub['kill'].e,
				() => view.executeDockerAction(dm2.container_kill, {id: cont.Id}, dm2.Types['container'].sub['kill'].i18n, {showOutput: true, showSuccess: false}), !active),

			btn('cbi-button-neutral', _('Export this container'), dm2.Types['container'].sub['export'].e,
				() => { window.location.href = `${view.dockerman_url}/container/export/${cont.Id}`; }),

			btn('cbi-button-negative', dm2.ActionTypes['remove'].i18n, dm2.ActionTypes['remove'].e,
				() => view.executeDockerAction(dm2.container_remove, {id: cont.Id, query: {force: false}}, dm2.ActionTypes['remove'].i18n, {showOutput: true, showSuccess: false})),

			btn('cbi-button-negative', dm2.ActionTypes['force_remove'].i18n, dm2.ActionTypes['force_remove'].e,
				() => view.executeDockerAction(dm2.container_remove, {id: cont.Id, query: {force: true}}, _('Force Remove'), {showOutput: true, showSuccess: false}), false, true),
		];
	},

	buildPortLinks(ports) {
		if (!Array.isArray(ports) || ports.length === 0) return '';
		const LOCAL_IPS = new Set(['0.0.0.0', '::']);
		const sorted = [...ports].sort((a, b) => {
			const aHasPub = a.PublicPort ? 1 : 0;
			const bHasPub = b.PublicPort ? 1 : 0;
			if (aHasPub !== bHasPub) return bHasPub - aHasPub;
			return (a.PrivatePort || 0) - (b.PrivatePort || 0);
		});
		const lines = sorted.map(p => {
			const ip = p.IP || '';
			const pub = p.PublicPort || '';
			const priv = p.PrivatePort || '';
			const type = p.Type || '';
			const isIPv6 = ip.includes(':');
			const isLocal = LOCAL_IPS.has(ip);
			const displayIp = isIPv6 ? `[${ip}]` : ip;
			let label;
			if (pub && ip) label = `${displayIp}:${pub}->${priv}/${type}`;
			else if (pub) label = `${pub}->${priv}/${type}`;
			else label = `${priv}/${type}`;
			if (type === 'tcp' && pub) {
				const host = isLocal ? window.location.hostname : displayIp;
				return E('div', {}, [ E('a', {
					href: `http://${host}:${pub}`,
					target: '_blank',
					rel: 'noopener noreferrer',
					title: _('Open in browser'),
				}, [ label ]) ]);
			}
			return E('div', {}, [ label ]);
		});
		return E('div', {}, lines);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null,
});
