// Lifted from: orca src/shared/workspace-setup/environment-doctor/environment-doctor-runtime.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
// Zod-free so capability lists that reach the mobile web bundle can import it.
export const ENVIRONMENT_DOCTOR_METHOD = 'environment.doctor' as const
// Hosts that run the environment doctor on their own checkout; older hosts skip the build checks.
export const ENVIRONMENT_DOCTOR_RUNTIME_CAPABILITY = 'environment.doctor.v1' as const
