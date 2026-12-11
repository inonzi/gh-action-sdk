'use strict';
'require form';
'require fs';
'require uci';
'require dockerman.common as dm2';

/*
Copyright 2026
Docker manager JS for Luci by Paul Donald <newtwen+github@gmail.com> 
Based on Docker Lua by lisaac <https://github.com/lisaac/luci-app-dockerman>
LICENSE: GPLv2.0
*/

/**
 * Returns a Set of image IDs in use by containers
 * @param {Array} containers - Array of container objects
 * @returns {Set<string>} Set of image IDs
 */
function getImagesInUseByContainers(containers) {
	const inUse = new Set();
	for (const c of containers || []) {
		if (c.ImageID) inUse.add(c.ImageID);
		else if (c.Image) inUse.add(c.Image);
	}
	return inUse;
}

/**
 * Returns a Set of network IDs in use by containers
 * @param {Array} containers - Array of container objects
 * @returns {Set<string>} Set of network IDs
 */
function getNetworksInUseByContainers(containers) {
	const inUse = new Set();
	for (const c of containers || []) {
		const networks = c.NetworkSettings?.Networks;
		if (networks && typeof networks === 'object') {
			for (const netName in networks) {
				const net = networks[netName];
				if (net.NetworkID) inUse.add(net.NetworkID);
				else if (netName) inUse.add(netName);
			}
		}
	}
	return inUse;
}

/**
 * Returns a Set of volume mountpoints in use by containers
 * @param {Array} containers - Array of container objects
 * @returns {Set<string>} Set of volume names or mountpoints
 */
function getVolumesInUseByContainers(containers) {
	const inUse = new Set();
	for (const c of containers || []) {
		const mounts = c.Mounts;
		if (Array.isArray(mounts)) {
			for (const m of mounts) {
				if (m.Type === 'volume' && m.Name) inUse.add(m.Name);
			}
		}
	}
	return inUse;
}


return dm2.dv.extend({
	load() {
		// const now = Math.floor(Date.now() / 1000);

		return Promise.all([
			dm2.docker_version(),
			dm2.docker_info(),
			// dm2.docker_df(), // takes > 20 seconds on large docker environments
			dm2.container_list().then(r => r.body || []),
			dm2.image_list().then(r => r.body || []),
			dm2.network_list().then(r => r.body || []),
			dm2.volume_list().then(r => r.body || []),
			dm2.callMountPoints(),
		]);
	},

	handleAction(name, action, ev) {
		return dm2.callRcInit(name, action).then(function(ret) {
			if (ret)
				throw _('Command failed');

			return true;
		}).catch(function(e) {
			L.ui.addTimeLimitedNotification(null, E('p', _('Failed to execute "/etc/init.d/%s %s" action: %s').format(name, action, e)), 5000, 'warning');
		});
	},

	render([version_response,
			info_response,
			// df_response,
			container_list,
			image_list,
			network_list,
			volume_list,
			mounts,
		]) {
		const version_headers = [];
		const version_body = [];
		const info_body = [];
		// const df_body = [];
		const docker_ep = uci.get('dockerd', 'globals', 'hosts');
		let isLocal = false;
		if (!docker_ep || docker_ep.length === 0 || docker_ep.map(e => e.includes('.sock')).filter(Boolean).length == 1)
			isLocal = true;

		if (info_response?.code !== 200) {
			return E('div', {}, [ info_response?.body?.message || _('Unable to retrieve Docker info') ]);
		}

		// 兜底：个别 dockerd 版本接口异常时避免整页 TypeError 白屏
		version_response = version_response || { body: {}, headers: {} };
		const vinfo = version_response.body || {};

		this.parseHeaders(version_response.headers || {}, version_headers);
		this.parseBody(version_response.body || {}, version_body);
		this.parseBody(info_response.body, info_body);
		// this.parseBody(df_response.body, df_body);
		const view = this;
		const info = info_response.body;

		this.concount = info?.Containers || 0;
		this.conactivecount = info?.ContainersRunning || 0;

		/* Because the df function that reconciles Volumes, Networks and Containers
		is slow on large and busy dockerd endpoints, we do it here manually. It's fast. */
		this.imgcount = image_list.length;
		this.imgactivecount = getImagesInUseByContainers(container_list)?.size || 0;

		this.netcount = network_list.length;
		this.netactivecount = getNetworksInUseByContainers(container_list)?.size || 0;

		this.volcount = volume_list?.Volumes?.length;
		this.volactivecount = getVolumesInUseByContainers(container_list)?.size || 0;

		this.freespace = isLocal ? mounts.find(m => m.mount === info?.DockerRootDir)?.avail || 0 : 0;
		if (isLocal && this.freespace !== 0)
			this.freespace = '(' + '%1024.2m'.format(this.freespace) + ' ' + _('Available') + ')';

		const mainContainer = E('div', { 'class': 'dm-page' });

		// 标题（Docker 官方台标）+ 说明
		mainContainer.appendChild(E('h2', { 'class': 'dm-title' }, [
			dm2.dockerLogo(30), _('Docker - Overview'),
		]));
		mainContainer.appendChild(E('p', { 'class': 'dm-descr' }, [
			_('An overview with the relevant data is displayed here with which the LuCI docker client is connected.'),
			' ',
			E('a', { href: 'https://github.com/openwrt/luci/blob/master/applications/luci-app-dockerman/README.md' }, ['README'])
		]));

		if (isLocal)
			mainContainer.appendChild(E('div', { 'class': 'dm-toolbar' }, [
				E('button', { 'class': 'cbi-button cbi-button-action', 'click': () => this.handleAction('dockerd', 'restart') }, _('Restart', 'daemon restart action')),
				E('button', { 'class': 'cbi-button cbi-button-negative', 'click': () => this.handleAction('dockerd', 'stop') }, _('Stop', 'daemon stop action')),
			]));

		// 系统信息：数据驱动，行数由数据决定
		const fmtMem = (v) => (typeof v === 'number' && v > 0) ? '%1024.2m'.format(v) : '-';
		const summaryRows = [
			[ _('Docker Version'), vinfo.Version || '-' ],
			[ _('Api Version'), vinfo.ApiVersion || '-' ],
			[ _('CPUs'), info_response.body.NCPU ?? '-' ],
			[ _('Total Memory'), fmtMem(info_response.body.MemTotal) ],
			[ _('Docker Root Dir'), `${info_response.body.DockerRootDir} ${ (isLocal && this.freespace) ? this.freespace : '' }` ],
			[ _('Index Server Address'), info_response.body.IndexServerAddress ],
			[ _('Registry Mirrors'), info_response.body.RegistryConfig?.Mirrors || '-' ],
		];
		// 把 {entry,value} 数组渲染成行；环境变量有多少行就渲染多少行（不写死）
		const infoCard = (title, rows) => E('div', { 'class': 'dm-info' }, [
			E('h3', {}, title),
			...rows.map(r => E('div', { 'class': 'row' }, [
				E('span', { 'class': 'key' }, String(r.entry ?? '')),
				E('span', { 'class': 'val' }, String(r.value ?? '')),
			])),
		]);

		mainContainer.appendChild(E('div', { 'class': 'dm-infogrid' }, [
			infoCard(_('Info'), summaryRows.map(([k, v]) => ({ entry: k, value: v }))),
			infoCard(_('Version'), version_body),
			infoCard(_('Environment'), info_body),
		]));

		// 资源磁贴：随窗口自动拉伸；图标统一用 Docker 官方台标
		const tile = (url, caption, nums) => E('a', {
			'class': 'dm-tile', href: url, title: _('Go to relevant configuration page')
		}, [
			E('span', { 'class': 'ico' }, [ dm2.dockerLogo(46) ]),
			E('div', {}, [
				E('div', { 'class': 'nm' }, caption),
				E('div', { 'class': 'nums' }, nums),
			]),
		]);
		const inUse = (n) => n ? [ ' · ', E('span', { 'class': 'g' }, _('In Use') + ': ' + n) ] : '';
		mainContainer.appendChild(E('div', { 'class': 'dm-tiles' }, [
			tile(`${this.dockerman_url}/containers`, _('Containers'), [
				_('Total') + ': ', E('strong', {}, view.concount),
				' · ', _('Running') + ': ', E('strong', { 'class': 'g' }, view.conactivecount),
			]),
			tile(`${this.dockerman_url}/images`, _('Images'), [
				_('Total') + ': ', E('strong', {}, view.imgcount), inUse(view.imgactivecount),
			]),
			tile(`${this.dockerman_url}/networks`, _('Networks'), [
				_('Total') + ': ', E('strong', {}, view.netcount), inUse(view.netactivecount),
			]),
			tile(`${this.dockerman_url}/volumes`, _('Volumes'), [
				_('Total') + ': ', E('strong', {}, view.volcount), inUse(view.volactivecount),
			]),
		]));

		return mainContainer;
	},

});
