include $(TOPDIR)/rules.mk

# 定制版标记：主题自适应卡片 UI + 完整中文 po。
# 用独立版本号，避免与官方源同名包混淆（刷机后 apk add 不会被官方版覆盖）。
PKG_VERSION:=1.0.0-native

LUCI_TITLE:=LuCI Support for docker
LUCI_DEPENDS:=@(aarch64||arm||x86_64) \
	+luci-base \
	+docker \
	+ttyd \
	+dockerd \
	+docker-compose \
	+ucode-mod-socket

PKG_LICENSE:=AGPL-3.0
PKG_MAINTAINER:=Paul Donald <newtwen+github@gmail.com> \
		Florian Eckert <fe@dev.tdt.de>


include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
