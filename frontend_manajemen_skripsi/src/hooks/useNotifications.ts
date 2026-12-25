import useSWR from 'swr'
import React, { useEffect, useCallback, useRef, useState } from 'react'
import axios from '@/lib/axios'
import { getEcho } from '@/lib/echo'
import { useAuth } from '@/hooks/auth'
import { toast } from '@/hooks/use-toast'
import { ToastAction, type ToastActionElement } from '@/components/ui/toast'

export interface NotificationData {
    event_identity: string
    event_type: string
    title: string
    message: string
    url?: string
    metadata?: Record<string, any>
}

export interface AcademicNotificationItem {
    id: string
    type?: string
    notifiable_type?: string
    notifiable_id?: number
    data: NotificationData
    read_at: string | null
    created_at: string
    updated_at?: string
}

export type BrowserNotificationPermissionState = NotificationPermission | 'unsupported'

export interface UseNotificationsOptions {
    onNavigate?: (url: string) => void
}

export function isSafeInternalUrl(url: string | undefined | null): boolean {
    if (!url || typeof url !== 'string') return false
    const trimmed = url.trim()
    if (!trimmed.startsWith('/')) return false
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return false
    if (trimmed.includes('://')) return false
    return true
}

export function formatNotificationTime(dateString: string | null | undefined): string {
    if (!dateString) return ''
    try {
        const date = new Date(dateString)
        if (isNaN(date.getTime())) return ''

        const now = new Date()
        const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000)

        if (diffInSeconds < 60) return 'Baru saja'
        if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)} mnt lalu`
        if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)} jam lalu`
        if (diffInSeconds < 172800) return 'Kemarin'

        return date.toLocaleDateString('id-ID', {
            day: 'numeric',
            month: 'short',
        })
    } catch {
        return ''
    }
}

export function useNotifications(options?: UseNotificationsOptions) {
    const { user } = useAuth({ middleware: 'auth' })
    const [connectionState, setConnectionState] = useState<'connected' | 'connecting' | 'disconnected'>('disconnected')
    const [browserPermission, setBrowserPermission] = useState<BrowserNotificationPermissionState>('unsupported')
    const seenIdsRef = useRef<Set<string> | null>(null)
    const seenUserIdRef = useRef<number | string | null>(null)
    const onNavigateRef = useRef(options?.onNavigate)

    useEffect(() => {
        onNavigateRef.current = options?.onNavigate
    }, [options?.onNavigate])

    useEffect(() => {
        if (typeof window === 'undefined' || !('Notification' in window)) {
            setBrowserPermission('unsupported')
            return
        }
        setBrowserPermission(window.Notification.permission)
    }, [])

    const requestBrowserPermission = useCallback(async (): Promise<BrowserNotificationPermissionState> => {
        if (typeof window === 'undefined' || !('Notification' in window)) {
            setBrowserPermission('unsupported')
            return 'unsupported'
        }
        try {
            const result = await window.Notification.requestPermission()
            setBrowserPermission(result)
            return result
        } catch {
            return window.Notification.permission
        }
    }, [])

    // 1. Fetch Notifikasi List (dengan fallback polling jika WebSocket offline)
    const {
        data: listResponse,
        error: listError,
        mutate: mutateList,
    } = useSWR(
        user ? '/api/notifications' : null,
        () => axios.get('/api/notifications?per_page=15').then(res => res.data),
        {
            revalidateOnFocus: true,
            refreshInterval: connectionState === 'connected' ? 60000 : 10000,
            shouldRetryOnError: false,
        }
    )

    // 2. Fetch Unread Count
    const {
        data: unreadResponse,
        error: unreadError,
        mutate: mutateUnread,
    } = useSWR(
        user ? '/api/notifications/unread-count' : null,
        () => axios.get('/api/notifications/unread-count').then(res => res.data),
        {
            revalidateOnFocus: true,
            refreshInterval: connectionState === 'connected' ? 60000 : 10000,
            shouldRetryOnError: false,
        }
    )

    const isListLoading = Boolean(user && !listResponse && !listError)
    const isUnreadLoading = Boolean(user && !unreadResponse && !unreadError)

    const notifications: AcademicNotificationItem[] = listResponse?.data || []
    const unreadCount: number = unreadResponse?.data?.unread_count ?? 0

    const notifyWebsitePopup = useCallback((payload: {
        id?: string
        title?: string
        message?: string
        url?: string
    }) => {
        const notifId = payload.id ? String(payload.id) : null
        if (notifId) {
            if (!seenIdsRef.current) {
                seenIdsRef.current = new Set()
            }
            if (seenIdsRef.current.has(notifId)) {
                return
            }
            seenIdsRef.current.add(notifId)
        }

        const title = payload.title || 'Pemberitahuan Akademik'
        const message = payload.message || ''
        const safeUrl = isSafeInternalUrl(payload.url) ? String(payload.url).trim() : null

        toast({
            title,
            description: message,
            action: safeUrl && onNavigateRef.current
                ? (React.createElement(
                    ToastAction,
                    {
                        altText: 'Buka',
                        onClick: () => onNavigateRef.current?.(safeUrl),
                    },
                    'Buka'
                ) as unknown as ToastActionElement)
                : undefined,
        })

        if (
            typeof window !== 'undefined' &&
            'Notification' in window &&
            window.Notification.permission === 'granted'
        ) {
            try {
                const browserNotif = new window.Notification(title, {
                    body: message,
                    icon: '/images/logo-unuha.webp',
                    tag: notifId || undefined,
                })
                browserNotif.onclick = () => {
                    window.focus()
                    if (safeUrl && onNavigateRef.current) {
                        onNavigateRef.current(safeUrl)
                    }
                    browserNotif.close()
                }
            } catch {
                // Abaikan bila browser memblokir pembuatan popup native
            }
        }
    }, [])

    // Deteksi notifikasi baru hasil sinkronisasi API (termasuk saat WebSocket offline)
    useEffect(() => {
        const currentUserId = user?.id ?? null
        if (seenUserIdRef.current !== currentUserId) {
            seenUserIdRef.current = currentUserId
            seenIdsRef.current = null
        }

        if (!Array.isArray(listResponse?.data)) {
            return
        }

        const items = listResponse.data as AcademicNotificationItem[]
        if (seenIdsRef.current === null) {
            seenIdsRef.current = new Set(items.map((item) => item.id))
            return
        }

        const unseenUnread = items.filter(
            (item) => !item.read_at && !seenIdsRef.current?.has(item.id)
        )

        for (const item of unseenUnread) {
            notifyWebsitePopup({
                id: item.id,
                title: item.data?.title,
                message: item.data?.message,
                url: item.data?.url,
            })
        }

        for (const item of items) {
            seenIdsRef.current.add(item.id)
        }
    }, [listResponse, user?.id, notifyWebsitePopup])

    // 3. Mark Single as Read
    const markAsRead = useCallback(async (id: string) => {
        try {
            // Optimistic update
            await mutateList((current: any) => {
                if (!current?.data) return current
                return {
                    ...current,
                    data: current.data.map((item: AcademicNotificationItem) =>
                        item.id === id ? { ...item, read_at: new Date().toISOString() } : item
                    ),
                }
            }, false)

            await mutateUnread((current: any) => {
                if (!current?.data) return current
                return {
                    ...current,
                    data: {
                        unread_count: Math.max(0, (current.data.unread_count || 1) - 1),
                    },
                }
            }, false)

            await axios.patch(`/api/notifications/${id}/read`)
            await mutateList()
            await mutateUnread()
        } catch (error) {
            console.error('[NOTIF] Gagal menandai notifikasi dibaca:', error)
            await mutateList()
            await mutateUnread()
        }
    }, [mutateList, mutateUnread])

    // 4. Mark All as Read
    const markAllRead = useCallback(async () => {
        try {
            // Optimistic update
            await mutateList((current: any) => {
                if (!current?.data) return current
                return {
                    ...current,
                    data: current.data.map((item: AcademicNotificationItem) => ({
                        ...item,
                        read_at: item.read_at || new Date().toISOString(),
                    })),
                }
            }, false)

            await mutateUnread({
                status: 'success',
                data: { unread_count: 0 },
            }, false)

            await axios.patch('/api/notifications/mark-all-read')
            await mutateList()
            await mutateUnread()
        } catch (error) {
            console.error('[NOTIF] Gagal menandai semua dibaca:', error)
            await mutateList()
            await mutateUnread()
        }
    }, [mutateList, mutateUnread])

    // 5. Setup Real-time Private Channel Listener
    useEffect(() => {
        if (!user?.id) {
            return
        }

        const echo = getEcho()
        if (!echo) {
            return
        }

        const channelName = `users.${user.id}.notifications`
        const privateChannel = echo.private(channelName)

        // Update connection state
        if ((echo.connector as any)?.pusher?.connection) {
            const pusherConnection = (echo.connector as any).pusher.connection
            setConnectionState(pusherConnection.state === 'connected' ? 'connected' : 'connecting')

            pusherConnection.bind('connected', () => setConnectionState('connected'))
            pusherConnection.bind('connecting', () => setConnectionState('connecting'))
            pusherConnection.bind('disconnected', () => setConnectionState('disconnected'))
            pusherConnection.bind('failed', () => setConnectionState('disconnected'))
        }

        const handleBroadcast = (incoming: any) => {
            if (incoming) {
                notifyWebsitePopup({
                    id: incoming.id,
                    title: incoming.title,
                    message: incoming.message,
                    url: incoming.url,
                })
            }
            // Sync with backend API source of truth
            mutateList()
            mutateUnread()
        }

        // Listen on custom event name from AcademicNotificationBroadcasted::broadcastAs()
        privateChannel.listen('.academic.notification', handleBroadcast)
        privateChannel.listen('academic.notification', handleBroadcast)

        return () => {
            privateChannel.stopListening('.academic.notification')
            privateChannel.stopListening('academic.notification')
            echo.leave(channelName)
        }
    }, [user?.id, mutateList, mutateUnread, notifyWebsitePopup])

    return {
        notifications,
        unreadCount,
        isLoading: isListLoading || isUnreadLoading,
        isError: !!listError || !!unreadError,
        connectionState,
        browserPermission,
        requestBrowserPermission,
        markAsRead,
        markAllRead,
        refresh: () => {
            mutateList()
            mutateUnread()
        },
    }
}
