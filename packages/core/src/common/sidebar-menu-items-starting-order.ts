/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export enum SidebarMenuItem {
  Favorites = "sidebar-item-favorites",
  ClusterOverview = "sidebar-item-cluster-overview",
  ControlPlane = "sidebar-item-control-plane",
  Intelligence = "sidebar-item-intelligence",
  Checks = "sidebar-item-checks",
  Skills = "sidebar-item-skills",
  Changes = "sidebar-item-changes",
  Nodes = "sidebar-item-nodes",
  Gpus = "sidebar-item-gpus",
  Workloads = "sidebar-item-workloads",
  Config = "sidebar-item-config",
  Network = "sidebar-item-network",
  Storage = "sidebar-item-storage",
  Devices = "sidebar-item-devices",
  Namespaces = "sidebar-item-namespaces",
  Events = "sidebar-item-events",
  Helm = "sidebar-item-helm",
  UserManagement = "sidebar-item-user-management",
  CustomResources = "sidebar-item-custom-resources",
}

export const sidebarMenuItemIds: Record<SidebarMenuItem, number> = {
  [SidebarMenuItem.Favorites]: 0,
  [SidebarMenuItem.ClusterOverview]: 10,
  [SidebarMenuItem.ControlPlane]: 11,
  [SidebarMenuItem.Intelligence]: 12,
  [SidebarMenuItem.Checks]: 12,
  [SidebarMenuItem.Skills]: 13,
  [SidebarMenuItem.Changes]: 14,
  [SidebarMenuItem.Nodes]: 20,
  [SidebarMenuItem.Gpus]: 21,
  [SidebarMenuItem.Workloads]: 30,
  [SidebarMenuItem.Config]: 40,
  [SidebarMenuItem.Network]: 50,
  [SidebarMenuItem.Storage]: 60,
  [SidebarMenuItem.Devices]: 65,
  [SidebarMenuItem.Namespaces]: 70,
  [SidebarMenuItem.Events]: 80,
  [SidebarMenuItem.Helm]: 90,
  [SidebarMenuItem.UserManagement]: 100,
  [SidebarMenuItem.CustomResources]: 110,
};
