import useSWR from 'swr'
import axios from '@/lib/axios'
import { useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { destroyEcho } from '@/lib/echo'
import { cleanupBchatOnLogoutIfPublic } from '@/lib/bchat/device/bchat-device-mode'

/**
 * @param {{ middleware?: string, redirectIfAuthenticated?: string }} [options]
 */
export const useAuth = ({ middleware, redirectIfAuthenticated } = {}) => {

    const router = useRouter()
    const params = useParams()

    const { data: user, error, mutate } = useSWR(
        '/api/user',
        () =>
            axios
                .get('/api/user')
                .then(res => res.data)
                .catch(error => {
                    // Perubahan 1 (A-02): Guard network error — periksa keberadaan response
                    // sebelum mengakses status agar tidak menyebabkan TypeError
                    if (!error.response) throw error
                    if (error.response.status !== 409) throw error

                    router.push('/verify-email')
                }),
        {
            shouldRetryOnError: false,
        },
    )

    const csrf = () => axios.get('/sanctum/csrf-cookie')



    const register = async ({ setErrors, ...props }) => {
        try {
            await csrf()
            setErrors([])

            await axios.post('/register', props)
            await mutate()
        } catch (error) {
            console.error('Registration error:', error)

            if (error.response?.status === 422) {
                setErrors(error.response.data.errors)
                return
            }

            setErrors({
                general: [
                    error.response?.data?.message ||
                    'Registrasi gagal. Periksa koneksi atau server, lalu coba lagi.',
                ],
            })
        }
    }



    const login = async ({ setErrors, setStatus, ...props }) => {
        await csrf()

        setErrors([])
        setStatus(null)

        axios
            .post('/login', props)
            .then(() => mutate())
            .catch(error => {
                if (error.response.status !== 422) throw error

                setErrors(error.response.data.errors)
            })
    }

    const forgotPassword = async ({ email, setErrors, setStatus }) => {
        await csrf()

        setErrors([])
        setStatus(null)

        axios
            .post('/forgot-password', { email })
            .then(response => setStatus(response.data.status))
            .catch(error => {
                if (error.response?.status === 422) {
                    setErrors(error.response.data.errors)
                } else {
                    console.error('Detail Error Forgot Password:', error)
                    setErrors({
                        email: [
                            error.response?.data?.message ||
                            'Gagal terhubung ke server backend. Pastikan server Laravel aktif dan konfigurasi CORS/Email sudah benar.'
                        ],
                    })
                }
            })
    }

    const resetPassword = async ({ setErrors, setStatus, ...props }) => {
        await csrf()

        setErrors([])
        setStatus(null)

        axios
            .post('/reset-password', { token: params.token, ...props })
            .then(response =>
                router.push('/login?reset=' + btoa(response.data.status)),
            )
            .catch(error => {
                if (error.response.status !== 422) throw error

                setErrors(error.response.data.errors)
            })
    }

    const resendEmailVerification = ({ setStatus }) => {
        axios
            .post('/email/verification-notification')
            .then(response => setStatus(response.data.status))
    }

    const logout = async () => {
        try {
            destroyEcho()
        } catch (e) {
            console.error('[AUTH] Gagal mendiskoneksi Echo saat logout:', e)
        }

        try {
            await cleanupBchatOnLogoutIfPublic()
        } catch (e) {
            console.error('[AUTH] Gagal membersihkan cache publik B-CHAT saat logout:', e)
        }

        if (!error) {
            await axios.post('/logout').then(() => mutate())
        }

        window.location.pathname = '/login'
    }

    useEffect(() => {
        const getRedirectPath = (user) => {
            if (user?.role === 'admin') return '/dashboardadmin'
            if (user?.role === 'dosen') return '/dashboarddosen'
            if (user?.role === 'mahasiswa') return '/dashboardmahasiswa'
            return redirectIfAuthenticated
        }

        if (middleware === 'guest' && redirectIfAuthenticated && user) {
            router.push(getRedirectPath(user))
        }

        if (middleware === 'auth' && (user && !user.email_verified_at)) {
            router.push('/verify-email')
        }

        if (
            window.location.pathname === '/verify-email' &&
            user?.email_verified_at
        ) {
            router.push(getRedirectPath(user))
        }
        // Perubahan 2 (A-02): Logout hanya jika server mengonfirmasi HTTP 401 (sesi tidak valid).
        // Network error, HTTP 403, dan HTTP 500 tidak memicu logout otomatis.
        if (middleware === 'auth' && error?.response?.status === 401) logout()
    }, [user, error])

    return {
        user,
        register,
        login,
        forgotPassword,
        resetPassword,
        resendEmailVerification,
        logout,
    }
}
