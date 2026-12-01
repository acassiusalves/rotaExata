"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.retryRotaBoardMirror = exports.captureRotaBoardNotices = exports.captureRotaBoardServices = exports.captureRotaBoardRoutes = exports.reconcileRotaEarnings = exports.retryRotaEarnings = exports.captureRotaEarnings = exports.forceCompleteService = exports.reopenRoute = exports.resendRouteToDriver = exports.autoCompleteRoutes = exports.generateDriverImpersonationToken = exports.forceCleanupOfflineDrivers = exports.cleanupOfflineDrivers = exports.syncAuthUsers = exports.forceLogoutDriver = exports.authUserMirror = exports.sendCustomNotification = exports.notifyRouteChanges = exports.completeRoute = exports.duplicateRoute = exports.updateRouteDriver = exports.updateRouteName = exports.deleteRoute = exports.updateDriverProfile = exports.resetUserPassword = exports.deleteUser = exports.inviteUser = void 0;
const firestore_1 = require("firebase-functions/v2/firestore");
const params_1 = require("firebase-functions/params");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const earnings_source_adapter_1 = require("./earnings-source-adapter");
const earnings_source_bridge_1 = require("./earnings-source-bridge");
const route_board_bridge_1 = require("./route-board-bridge");
const https_1 = require("firebase-functions/v2/https");
const functionsV1 = __importStar(require("firebase-functions/v1"));
const app_1 = require("firebase-admin/app");
const auth_1 = require("firebase-admin/auth");
const firestore_2 = require("firebase-admin/firestore");
const messaging_1 = require("firebase-admin/messaging");
const node_crypto_1 = require("node:crypto");
const driver_push_1 = require("./driver-push");
const invite_conflict_1 = require("./invite-conflict");
const legacy_driver_accounts_1 = require("./legacy-driver-accounts");
const legacy_staff_cutover_1 = require("./legacy-staff-cutover");
const sync_user_1 = require("./sync-user");
const auto_completion_1 = require("./auto-completion");
const push_outcome_1 = require("./push-outcome");
const route_reopen_1 = require("./route-reopen");
(0, app_1.initializeApp)();
const earningsBridgeAccount = (0, params_1.defineString)("ROTA_EARNINGS_BRIDGE_EMAIL");
const ADMIN_ROLES = ["admin", "socio", "gestor"];
const DEFAULT_TEMPORARY_PASSWORD = "123456";
const ACTIVE_DRIVER_ROUTE_STATUSES = new Set([
    "draft",
    "pending",
    "organizing",
    "dispatched",
    "in_progress",
    "partial",
]);
async function assertAuthorizedRole(uid, errorMessage) {
    if (!uid) {
        throw new https_1.HttpsError("unauthenticated", "Usuário não autenticado");
    }
    const db = (0, firestore_2.getFirestore)();
    const userDoc = await db.collection("users").doc(uid).get();
    const userRole = userDoc.data()?.role || "";
    if (!ADMIN_ROLES.includes(userRole)) {
        throw new https_1.HttpsError("permission-denied", errorMessage);
    }
    return userRole;
}
async function assertLegacyDriverAccountAllowed(action) {
    if ("role" in action && action.role !== "driver")
        return;
    const db = (0, firestore_2.getFirestore)();
    const phase = await db.doc("rotaAuthTransition/driver").get();
    const profile = "uid" in action && (0, legacy_driver_accounts_1.isNativeDriverUuid)(action.uid) ? (await db.collection("users").doc(action.uid).get()).data() : undefined;
    if ((0, legacy_driver_accounts_1.blocksLegacyDriverAccountAction)(phase.data(), action, profile)) {
        throw new https_1.HttpsError("failed-precondition", "Use o painel nativo de contas de motoristas em /driver/admin/accounts.");
    }
}
async function assertLegacyRotaStaffEnabled(req) {
    if (!req.auth)
        throw new https_1.HttpsError("unauthenticated", "Sessão operacional ausente");
    const phase = (await (0, firestore_2.getFirestore)().doc("rotaAuthTransition/staff").get()).data();
    if (!(0, legacy_staff_cutover_1.legacyRotaStaffAllowed)(phase)) {
        throw new https_1.HttpsError("failed-precondition", "Abra o RotaExata e entre com sua conta Lunna.");
    }
}
async function requireOperationalOperator(req, roles = ADMIN_ROLES) {
    const token = req.rawRequest?.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!req.auth || !token || token.length > 16384)
        throw new https_1.HttpsError("unauthenticated", "Sessão operacional ausente");
    const verified = await (0, auth_1.getAuth)().verifyIdToken(token, true).catch(() => null);
    if (!verified || verified.uid !== req.auth.uid || verified.firebase.sign_in_provider === "custom") {
        throw new https_1.HttpsError("permission-denied", "Sessão operacional inválida");
    }
    const profile = (await (0, firestore_2.getFirestore)().collection("users").doc(verified.uid).get()).data();
    if (!profile || !roles.includes(profile.role) || profile.active === false || profile.disabled === true || profile.mustChangePassword === true) {
        throw new https_1.HttpsError("permission-denied", "Apenas operadores ativos podem alterar a operação");
    }
    await assertLegacyDriverAccountAllowed({ uid: verified.uid });
    return { uid: verified.uid, profile };
}
function generateTemporaryPassword() {
    return `${(0, node_crypto_1.randomBytes)(18).toString("base64url")}Aa1!`;
}
async function reconcileServiceProgress(serviceId) {
    const db = (0, firestore_2.getFirestore)();
    const serviceRef = db.collection("services").doc(serviceId);
    const serviceDoc = await serviceRef.get();
    if (!serviceDoc.exists) {
        return;
    }
    const serviceData = serviceDoc.data();
    const allServiceRoutes = await db.collection("routes")
        .where("serviceId", "==", serviceId)
        .get();
    let completedRoutes = 0;
    let completedDeliveries = 0;
    let hasInProgressRoute = false;
    allServiceRoutes.forEach((routeDoc) => {
        const route = routeDoc.data();
        if (route.status === "completed" || route.status === "completed_auto") {
            completedRoutes++;
            if (Array.isArray(route.stops)) {
                completedDeliveries += route.stops.filter((stop) => stop.deliveryStatus === "completed").length;
            }
            return;
        }
        if (route.status === "in_progress") {
            hasInProgressRoute = true;
        }
    });
    const totalRoutes = allServiceRoutes.size;
    let newServiceStatus = serviceData?.status;
    if (totalRoutes > 0 && completedRoutes === totalRoutes) {
        newServiceStatus = "completed";
    }
    else if (hasInProgressRoute) {
        newServiceStatus = "in_progress";
    }
    else if (completedRoutes > 0) {
        newServiceStatus = "partial";
    }
    else if (totalRoutes > 0) {
        newServiceStatus = "dispatched";
    }
    await serviceRef.update({
        "stats.completedRoutes": completedRoutes,
        "stats.completedDeliveries": completedDeliveries,
        status: newServiceStatus,
        completedAt: newServiceStatus === "completed" ?
            (serviceData?.completedAt || firestore_2.FieldValue.serverTimestamp()) :
            firestore_2.FieldValue.delete(),
        updatedAt: firestore_2.FieldValue.serverTimestamp(),
    });
    console.log(`📊 Serviço ${serviceId} reconciliado: status=${newServiceStatus}, ` +
        `rotasConcluidas=${completedRoutes}/${totalRoutes}`);
}
/**
 * Gera o próximo código sequencial único para uma rota
 * Formato: RT-0001, RT-0002, RT-0003, etc.
 */
async function generateRouteCode() {
    const db = (0, firestore_2.getFirestore)();
    const counterRef = db.collection("counters").doc("routeCode");
    try {
        const newCount = await db.runTransaction(async (transaction) => {
            const counterDoc = await transaction.get(counterRef);
            let currentCount = 0;
            if (counterDoc.exists) {
                const data = counterDoc.data();
                currentCount = data?.count || 0;
            }
            const nextCount = currentCount + 1;
            // Atualizar o contador
            transaction.set(counterRef, { count: nextCount }, { merge: true });
            return nextCount;
        });
        // Formatar o código com padding de zeros (ex: RT-0001)
        const code = `RT-${String(newCount).padStart(4, "0")}`;
        return code;
    }
    catch (error) {
        console.error("Erro ao gerar código da rota:", error);
        throw new https_1.HttpsError("internal", "Não foi possível gerar o código da rota");
    }
}
// --- Presence function ---
// Listens for changes to the Realtime Database and updates Firestore.
// COMMENTED OUT: Requires Realtime Database to be configured
// export const onUserStatusChanged = functions.region("southamerica-east1").database
//   .ref('/status/{uid}')
//   .onUpdate(async (change, context) => {
//     const eventStatus = change.after.val();
//     const firestore = getFirestore();
//     const userDocRef = firestore.doc(`users/${context.params.uid}`);
//     return userDocRef.update({
//       status: eventStatus.state,
//       lastSeenAt: FieldValue.serverTimestamp(),
//     });
//   });
/* ========== inviteUser (callable) ========== */
exports.inviteUser = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const email = String(d.email || "").trim().toLowerCase();
    const role = String(d.role || "").trim();
    const displayName = String(d.displayName || "");
    const phone = String(d.phone || "");
    if (!email || !role) {
        throw new https_1.HttpsError("invalid-argument", "email e role são obrigatórios");
    }
    try {
        await requireOperationalOperator(req);
        await assertLegacyDriverAccountAllowed({ role });
        const auth = (0, auth_1.getAuth)();
        const db = (0, firestore_2.getFirestore)();
        let user;
        let authUserExists = true;
        try {
            user = await auth.getUserByEmail(email);
        }
        catch {
            authUserExists = false;
            user = await auth.createUser({
                email,
                password: generateTemporaryPassword(),
                emailVerified: false,
                displayName: displayName || undefined,
            });
        }
        const userRef = db.collection("users").doc(user.uid);
        const existingUserDoc = await userRef.get();
        // Convite so vale para e-mail livre. Se a conta ja existe, seguir daqui
        // reescreveria o cadastro dela -- foi assim que um admin virou motorista
        // e perdeu o acesso ao Rota e ao Luna de uma vez. Nada foi escrito ainda.
        const conflitoDeConvite = (0, invite_conflict_1.checkInviteConflict)({
            email,
            requestedRole: role,
            authUserExists,
            existingRole: existingUserDoc.data()?.role,
        });
        if (conflitoDeConvite.blocked) {
            throw new https_1.HttpsError("already-exists", conflitoDeConvite.message);
        }
        // Update auth user if displayName is provided and different
        if (displayName && user.displayName !== displayName) {
            await auth.updateUser(user.uid, { displayName });
        }
        const userData = {
            email,
            role,
            displayName: displayName || "",
            name: displayName || "",
            phone: phone || "",
            updatedAt: firestore_2.FieldValue.serverTimestamp(),
        };
        if (!existingUserDoc.exists) {
            userData.createdAt = firestore_2.FieldValue.serverTimestamp();
            userData.status = "offline";
            userData.lastSeenAt = null;
        }
        if (role === "driver") {
            userData.vehicle = existingUserDoc.data()?.vehicle || {
                type: "N/A",
                plate: "N/A",
            };
        }
        userData.mustChangePassword = false;
        await userRef.set(userData, { merge: true });
        return { ok: true, uid: user.uid, role };
    }
    catch (err) {
        if (err instanceof https_1.HttpsError) {
            throw err;
        }
        const msg = err instanceof Error ? err.message : "Falha ao convidar";
        throw new https_1.HttpsError("internal", msg);
    }
});
/* ========== deleteUser (callable) ========== */
exports.deleteUser = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const uid = String(d.uid || "").trim();
    await requireOperationalOperator(req);
    if (!uid) {
        throw new https_1.HttpsError("invalid-argument", "UID do usuário é obrigatório");
    }
    await assertLegacyDriverAccountAllowed({ uid });
    try {
        const db = (0, firestore_2.getFirestore)();
        const auth = (0, auth_1.getAuth)();
        const assignedRoutesSnapshot = await db
            .collection("routes")
            .where("driverId", "==", uid)
            .get();
        const blockingRoutes = assignedRoutesSnapshot.docs.filter((routeDoc) => {
            const status = routeDoc.data()?.status;
            return ACTIVE_DRIVER_ROUTE_STATUSES.has(status);
        });
        if (blockingRoutes.length > 0) {
            const routeExamples = blockingRoutes
                .slice(0, 3)
                .map((routeDoc) => routeDoc.data()?.code || routeDoc.id)
                .join(", ");
            throw new https_1.HttpsError("failed-precondition", `Este motorista ainda possui ${blockingRoutes.length} rota(s) ativa(s): ${routeExamples}. Reatribua ou finalize essas rotas antes de remover o cadastro.`);
        }
        // Delete from Firebase Authentication
        await auth.deleteUser(uid);
        // Delete from Firestore
        await db.collection("users").doc(uid).delete();
        return { ok: true, message: `Usuário ${uid} removido com sucesso.` };
    }
    catch (err) {
        const error = err;
        const msg = error.message || "Falha ao remover usuário";
        // If user not in auth, it's not a critical failure,
        // still try to delete from firestore as the main goal.
        if (error.code === 'auth/user-not-found') {
            try {
                const db = (0, firestore_2.getFirestore)();
                await db.collection("users").doc(uid).delete();
                return { ok: true, message: `Usuário ${uid} removido do Firestore (não encontrado na Autenticação).` };
            }
            catch (dbErr) {
                const dbMsg = dbErr instanceof Error ? dbErr.message : "Falha ao remover do Firestore";
                throw new https_1.HttpsError("internal", dbMsg);
            }
        }
        throw new https_1.HttpsError("internal", msg);
    }
});
/* ========== resetUserPassword (callable) ========== */
exports.resetUserPassword = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const uid = String(d.uid || "").trim();
    if (!uid) {
        throw new https_1.HttpsError("invalid-argument", "UID do usuário é obrigatório");
    }
    const operator = await requireOperationalOperator(req);
    const requesterRole = operator.profile.role;
    const requesterUid = operator.uid;
    try {
        await assertLegacyDriverAccountAllowed({ uid });
        const auth = (0, auth_1.getAuth)();
        const db = (0, firestore_2.getFirestore)();
        const userRef = db.collection("users").doc(uid);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
            throw new https_1.HttpsError("not-found", "Usuário não encontrado.");
        }
        const userData = userSnap.data() || {};
        const targetRole = String(userData.role || "").trim();
        if (targetRole === "admin" && requesterRole !== "admin") {
            throw new https_1.HttpsError("permission-denied", "Apenas administradores podem resetar a senha de outro admin.");
        }
        const targetRecord = await auth.updateUser(uid, {
            password: DEFAULT_TEMPORARY_PASSWORD,
        });
        await auth.revokeRefreshTokens(uid);
        await userRef.set({
            mustChangePassword: true,
            forceLogoutAt: firestore_2.FieldValue.serverTimestamp(),
            passwordResetAt: firestore_2.FieldValue.serverTimestamp(),
            passwordResetBy: requesterUid,
            passwordResetByRole: requesterRole,
            updatedAt: firestore_2.FieldValue.serverTimestamp(),
        }, { merge: true });
        return {
            ok: true,
            uid,
            email: targetRecord.email || userData.email || "",
            temporaryPassword: DEFAULT_TEMPORARY_PASSWORD,
            message: "Senha resetada com sucesso.",
        };
    }
    catch (err) {
        if (err instanceof https_1.HttpsError) {
            throw err;
        }
        const error = err;
        if (error.code === "auth/user-not-found") {
            throw new https_1.HttpsError("not-found", "Usuário não encontrado no Firebase Authentication.");
        }
        const msg = error.message || "Falha ao resetar senha do usuário.";
        throw new https_1.HttpsError("internal", msg);
    }
});
/* ========== updateDriverProfile (callable) ========== */
exports.updateDriverProfile = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const uid = String(d.uid || "").trim();
    const displayName = String(d.displayName || "").trim();
    const phone = String(d.phone || "").trim();
    const vehicleType = String(d.vehicle?.type || "").trim();
    const vehiclePlate = String(d.vehicle?.plate || "").trim().toUpperCase();
    await requireOperationalOperator(req);
    if (!uid || !displayName) {
        throw new https_1.HttpsError("invalid-argument", "uid e displayName são obrigatórios");
    }
    const db = (0, firestore_2.getFirestore)();
    const userRef = db.collection("users").doc(uid);
    const userDoc = await userRef.get();
    if (!userDoc.exists) {
        throw new https_1.HttpsError("not-found", "Motorista não encontrado");
    }
    const userData = userDoc.data();
    if (userData?.role !== "driver") {
        throw new https_1.HttpsError("invalid-argument", "O usuário informado não é um motorista");
    }
    const normalizedVehicle = {
        type: vehicleType || "N/A",
        plate: vehiclePlate || "N/A",
    };
    if (!userData.nativeDriverProvisioningId)
        await (0, auth_1.getAuth)().updateUser(uid, { displayName });
    await userRef.set({
        displayName,
        name: displayName,
        phone,
        vehicle: normalizedVehicle,
        updatedAt: firestore_2.FieldValue.serverTimestamp(),
    }, { merge: true });
    const driverRoutesSnapshot = await db
        .collection("routes")
        .where("driverId", "==", uid)
        .get();
    const routesToUpdate = driverRoutesSnapshot.docs.filter((routeDoc) => {
        const status = routeDoc.data()?.status;
        return ACTIVE_DRIVER_ROUTE_STATUSES.has(status);
    });
    if (routesToUpdate.length > 0) {
        const batch = db.batch();
        routesToUpdate.forEach((routeDoc) => {
            batch.update(routeDoc.ref, {
                driverInfo: {
                    name: displayName,
                    vehicle: normalizedVehicle,
                },
                updatedAt: firestore_2.FieldValue.serverTimestamp(),
            });
        });
        await batch.commit();
    }
    return {
        ok: true,
        updatedRoutes: routesToUpdate.length,
    };
});
/* ========== deleteRoute (callable) ========== */
exports.deleteRoute = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    if (!routeId) {
        throw new https_1.HttpsError("invalid-argument", "ID da rota é obrigatório");
    }
    await requireOperationalOperator(req);
    try {
        const db = (0, firestore_2.getFirestore)();
        // Buscar a rota para verificar se pertence a um serviço
        const routeDoc = await db.collection("routes").doc(routeId).get();
        if (!routeDoc.exists) {
            throw new https_1.HttpsError("not-found", "Rota não encontrada");
        }
        const routeData = routeDoc.data();
        // Bloquear exclusão de rotas que pertencem a serviços Luna
        if (routeData?.serviceId) {
            throw new https_1.HttpsError("failed-precondition", "Não é possível excluir rotas que pertencem a um serviço Luna. " +
                "Para remover esta rota, acesse a página de organização do serviço e reorganize as paradas.");
        }
        await db.collection("routes").doc(routeId).delete();
        return { ok: true, message: `Rota ${routeId} removida com sucesso.` };
    }
    catch (error) {
        const msg = error.message || "Falha ao remover a rota.";
        throw new https_1.HttpsError("internal", `Firestore Error: ${msg}`);
    }
});
/* ========== updateRouteName (callable) ========== */
exports.updateRouteName = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    const name = String(d.name || "").trim();
    if (!routeId) {
        throw new https_1.HttpsError("invalid-argument", "ID da rota é obrigatório");
    }
    if (!name) {
        throw new https_1.HttpsError("invalid-argument", "Nome da rota é obrigatório");
    }
    await requireOperationalOperator(req);
    try {
        const db = (0, firestore_2.getFirestore)();
        await db.collection("routes").doc(routeId).update({ name });
        return { ok: true, message: `Nome da rota atualizado com sucesso.` };
    }
    catch (error) {
        const msg = error.message || "Falha ao atualizar o nome da rota.";
        throw new https_1.HttpsError("internal", `Firestore Error: ${msg}`);
    }
});
/* ========== updateRouteDriver (callable) ========== */
exports.updateRouteDriver = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    const driverId = String(d.driverId || "").trim();
    const driverInfo = d.driverInfo || null;
    if (!routeId) {
        throw new https_1.HttpsError("invalid-argument", "ID da rota é obrigatório");
    }
    if (!driverId) {
        throw new https_1.HttpsError("invalid-argument", "ID do motorista é obrigatório");
    }
    await requireOperationalOperator(req);
    try {
        const db = (0, firestore_2.getFirestore)();
        const routeRef = db.collection("routes").doc(routeId);
        await db.runTransaction(async (tx) => {
            const profile = (0, legacy_driver_accounts_1.isNativeDriverUuid)(driverId) ? (await tx.get(db.collection("users").doc(driverId))).data() : undefined;
            if (!(0, legacy_driver_accounts_1.sourceDriverAssignable)(driverId, profile))
                throw new https_1.HttpsError("failed-precondition", "O motorista selecionado está indisponível para despacho.");
            // Buscar a rota atual para verificar o status
            const routeDoc = await tx.get(routeRef);
            const routeData = routeDoc.data();
            const currentStatus = routeData?.status;
            // Se a rota não está em um status ativo, mudar para dispatched ao receber motorista
            const updateData = {
                driverId,
                driverInfo
            };
            // Status que precisam ser convertidos para 'dispatched' quando um motorista é atribuído
            const inactiveStatuses = ['draft', 'pending'];
            if (inactiveStatuses.includes(currentStatus)) {
                updateData.status = 'dispatched';
                console.log(`📦 Rota ${routeId} mudando de ${currentStatus} para dispatched`);
            }
            tx.update(routeRef, updateData);
        });
        return { ok: true, message: `Motorista da rota atualizado com sucesso.` };
    }
    catch (error) {
        if (error instanceof https_1.HttpsError)
            throw error;
        const msg = error.message || "Falha ao atualizar o motorista da rota.";
        throw new https_1.HttpsError("internal", `Firestore Error: ${msg}`);
    }
});
/* ========== duplicateRoute (callable) ========== */
exports.duplicateRoute = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    if (!routeId) {
        throw new https_1.HttpsError("invalid-argument", "ID da rota é obrigatório");
    }
    await requireOperationalOperator(req);
    try {
        const db = (0, firestore_2.getFirestore)();
        const routeDoc = await db.collection("routes").doc(routeId).get();
        if (!routeDoc.exists) {
            throw new https_1.HttpsError("not-found", "Rota não encontrada");
        }
        const routeData = routeDoc.data();
        if (!routeData) {
            throw new https_1.HttpsError("internal", "Dados da rota não encontrados");
        }
        // Gerar novo código sequencial para a rota duplicada
        const newCode = await generateRouteCode();
        // Criar uma cópia da rota com um novo nome e código
        const newRouteData = {
            ...routeData,
            code: newCode,
            name: `${routeData.name} (Cópia)`,
            createdAt: firestore_2.FieldValue.serverTimestamp(),
        };
        // Se a rota pertence a um serviço Luna, remover o vínculo
        // A rota duplicada será uma rota independente
        if (routeData.serviceId) {
            delete newRouteData.serviceId;
            delete newRouteData.serviceCode;
            // Alterar source para 'rota-exata' já que não faz mais parte do serviço Luna
            newRouteData.source = "rota-exata";
        }
        // Preserve the assignment only while its native projection permits dispatch.
        const target = db.collection("routes").doc();
        await db.runTransaction(async (tx) => {
            const driverId = newRouteData.driverId;
            const profile = (0, legacy_driver_accounts_1.isNativeDriverUuid)(driverId) ? (await tx.get(db.collection("users").doc(driverId))).data() : undefined;
            if (!(0, legacy_driver_accounts_1.sourceDriverAssignable)(driverId, profile))
                throw new https_1.HttpsError("failed-precondition", "O motorista selecionado está indisponível para despacho.");
            tx.create(target, newRouteData);
        });
        return { ok: true, message: `Rota duplicada com sucesso.` };
    }
    catch (error) {
        if (error instanceof https_1.HttpsError)
            throw error;
        const msg = error.message || "Falha ao duplicar a rota.";
        throw new https_1.HttpsError("internal", `Firestore Error: ${msg}`);
    }
});
/* ========== completeRoute (callable) ========== */
exports.completeRoute = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    const auth = await requireOperationalOperator(req, ["admin", "socio"]);
    try {
        const db = (0, firestore_2.getFirestore)();
        if (!routeId) {
            throw new https_1.HttpsError("invalid-argument", "ID da rota é obrigatório");
        }
        const routeRef = db.collection("routes").doc(routeId);
        const evidenceRef = db.collection("rotaEarningRouteEvidence").doc(routeId);
        const routeData = await db.runTransaction(async (transaction) => {
            const [route, evidence] = await transaction.getAll(routeRef, evidenceRef);
            if (!route.exists)
                throw new https_1.HttpsError("not-found", "Rota não encontrada");
            const data = route.data() ?? {};
            if (data.status === "completed" || data.status === "completed_auto")
                return data;
            const closed = { status: "completed", completedAt: firestore_2.Timestamp.now(), completedBy: auth.uid };
            const completion = (0, earnings_source_adapter_1.protectCompletion)({ ...data, ...closed, earningsSourceStart: evidence.data()?.start }, "admin-server-v1");
            transaction.update(routeRef, closed);
            transaction.set(evidenceRef, { completion: completion ?? null }, { merge: true });
            return data;
        });
        // Se a rota pertence a um serviço, atualizar as estatísticas do serviço
        if (routeData?.serviceId) {
            await reconcileServiceProgress(routeData.serviceId);
        }
        return { ok: true, message: `Rota marcada como concluída com sucesso.` };
    }
    catch (error) {
        if (error instanceof https_1.HttpsError)
            throw error;
        const msg = error.message || "Falha ao marcar a rota como concluída.";
        throw new https_1.HttpsError("internal", `Firestore Error: ${msg}`);
    }
});
/* ========== notifyRouteChanges (callable) ========== */
exports.notifyRouteChanges = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    const driverId = String(d.driverId || "").trim();
    const changes = d.changes || [];
    if (!routeId || !driverId) {
        throw new https_1.HttpsError("invalid-argument", "routeId e driverId são obrigatórios");
    }
    if (!Array.isArray(changes) || changes.length === 0) {
        throw new https_1.HttpsError("invalid-argument", "changes deve ser um array não vazio");
    }
    const operator = await requireOperationalOperator(req);
    try {
        const db = (0, firestore_2.getFirestore)();
        // Criar ou atualizar a notificação
        const notificationWrite = await db.collection("routeChangeNotifications").doc(routeId).set({
            routeId,
            driverId,
            changes,
            createdAt: firestore_2.FieldValue.serverTimestamp(),
            acknowledged: false,
        });
        // Marcar a rota com flag de mudanças pendentes
        await db.collection("routes").doc(routeId).update({
            pendingChanges: true,
            lastModifiedAt: firestore_2.FieldValue.serverTimestamp(),
            lastModifiedBy: operator.uid,
        });
        // Buscar FCM token do motorista
        const driverDoc = await db.collection("users").doc(driverId).get();
        const driverData = driverDoc.data();
        const fcmToken = driverData?.fcmToken;
        let push = { outcome: "skipped_no_token" };
        // Enviar push notification se o motorista tiver token FCM
        if (fcmToken) {
            const messaging = (0, messaging_1.getMessaging)();
            // Criar mensagem de notificação baseada no tipo de mudança
            let notificationTitle = "Alterações na Rota";
            let notificationBody = `Sua rota foi atualizada com ${changes.length} alteração${changes.length > 1 ? 'ões' : ''}.`;
            // Personalizar mensagem baseada no tipo de mudança mais prioritário
            const changeTypes = changes.map((c) => c.changeType);
            if (changeTypes.includes('address')) {
                notificationBody = `Endereço de parada foi modificado. Total: ${changes.length} alterações.`;
            }
            else if (changeTypes.includes('sequence')) {
                notificationBody = `Sequência de paradas foi alterada. Total: ${changes.length} alterações.`;
            }
            else if (changeTypes.includes('added')) {
                notificationBody = `Nova parada foi adicionada à rota. Total: ${changes.length} alterações.`;
            }
            else if (changeTypes.includes('removed')) {
                notificationBody = `Parada foi removida da rota. Total: ${changes.length} alterações.`;
            }
            // Usando apenas 'data' para evitar "from RotaExata" no Android
            const message = {
                data: {
                    routeId,
                    changeCount: String(changes.length),
                    type: 'route_change',
                    title: notificationTitle,
                    body: notificationBody,
                    notificationTitle, // Backup
                    notificationBody, // Backup
                },
                token: fcmToken,
                android: {
                    priority: 'high',
                    // Remove 'notification' para evitar o "from RotaExata"
                    // O Service Worker vai criar a notificação
                },
                webpush: {
                    notification: {
                        title: notificationTitle,
                        body: notificationBody,
                        icon: '/icons/pwa-192.png',
                        badge: '/icons/pwa-192.png',
                        requireInteraction: true,
                        tag: routeId,
                    },
                    fcmOptions: {
                        link: `/my-routes/${routeId}`,
                    },
                },
            };
            const deliverable = await (0, driver_push_1.driverPushMessage)(db, driverId, driverData, message);
            push = await (0, push_outcome_1.sendPushWithOutcome)(!!deliverable, () => messaging.send(deliverable));
            console.log("Resultado do push de alteração de rota", { routeId, driverId, ...push });
        }
        await (0, push_outcome_1.persistPushOutcome)(() => db.collection("routeChangeNotifications").doc(routeId)
            .update({ push }, { lastUpdateTime: notificationWrite.writeTime }));
        return { ok: true, push, message: "Notificação de mudanças criada com sucesso." };
    }
    catch (error) {
        const msg = error.message || "Falha ao notificar mudanças.";
        throw new https_1.HttpsError("internal", `Firestore Error: ${msg}`);
    }
});
/* ========== sendCustomNotification (callable) ========== */
exports.sendCustomNotification = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const title = String(d.title || "").trim();
    const message = String(d.message || "").trim();
    const driverIds = Array.isArray(d.driverIds) ? d.driverIds : [];
    const priority = String(d.priority || "medium").trim();
    const type = String(d.type || "system").trim();
    await requireOperationalOperator(req);
    try {
        const db = (0, firestore_2.getFirestore)();
        if (!title || !message) {
            throw new https_1.HttpsError("invalid-argument", "Título e mensagem são obrigatórios");
        }
        if (driverIds.length === 0) {
            throw new https_1.HttpsError("invalid-argument", "Selecione pelo menos um motorista");
        }
        const messaging = (0, messaging_1.getMessaging)();
        let successCount = 0;
        let failureCount = 0;
        // Enviar notificação push para cada motorista
        for (const driverId of driverIds) {
            try {
                // Buscar FCM token do motorista
                const driverDoc = await db.collection("users").doc(driverId).get();
                const driverData = driverDoc.data();
                const fcmToken = driverData?.fcmToken;
                if (!fcmToken) {
                    console.log(`⚠️ Motorista ${driverId} não tem FCM token`);
                    failureCount++;
                    continue;
                }
                // Montar mensagem de notificação
                // Usando apenas 'data' para evitar "from RotaExata" no Android
                const pushMessage = {
                    data: {
                        type,
                        priority,
                        customNotification: "true",
                        title, // Título
                        body: message, // Mensagem
                        notificationTitle: title, // Backup
                        notificationBody: message, // Backup
                    },
                    token: fcmToken,
                    android: {
                        priority: priority === "high" ? "high" : "normal",
                        // Remove 'notification' para evitar o "from RotaExata"
                        // O Service Worker vai criar a notificação
                    },
                    webpush: {
                        // Para web, precisamos do objeto notification
                        notification: {
                            title,
                            body: message,
                            icon: "/icons/pwa-192.png",
                            badge: "/icons/pwa-192.png",
                            requireInteraction: priority === "high",
                            tag: `custom-${Date.now()}`,
                        },
                        fcmOptions: {
                            link: "/driver/notifications",
                        },
                    },
                };
                const deliverable = await (0, driver_push_1.driverPushMessage)(db, driverId, driverData, pushMessage);
                if (!deliverable) {
                    failureCount++;
                    continue;
                }
                await messaging.send(deliverable);
                successCount++;
                console.log(`✅ Push notification enviada para motorista ${driverId}`);
            }
            catch (error) {
                console.error(`❌ Erro ao enviar push para motorista ${driverId}:`, error);
                failureCount++;
            }
        }
        return {
            ok: true,
            message: `Notificações enviadas: ${successCount} sucesso, ${failureCount} falhas`,
            successCount,
            failureCount,
        };
    }
    catch (error) {
        const msg = error.message || "Falha ao enviar notificações.";
        throw new https_1.HttpsError("internal", `Firestore Error: ${msg}`);
    }
});
/* ========== Espelho: Auth -> Firestore (v1 trigger) ========== */
exports.authUserMirror = functionsV1.region("southamerica-east1")
    .auth.user()
    .onCreate(async (u) => {
    const email = (u.email || "").toLowerCase();
    const db = (0, firestore_2.getFirestore)();
    const ref = db.collection("users").doc(u.uid);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) {
            const existingData = snap.data() || {};
            const updateData = {
                email,
                updatedAt: firestore_2.FieldValue.serverTimestamp()
            };
            if (u.displayName && !existingData.displayName) {
                updateData.displayName = u.displayName;
            }
            tx.set(ref, updateData, { merge: true });
        }
        else {
            // Define 'admin' role for specific email, otherwise default to 'vendedor'
            const role = email === 'acassiusalves@gmail.com' ? 'admin' : 'vendedor';
            tx.set(ref, {
                email,
                role: role,
                displayName: u.displayName || '',
                phone: u.phoneNumber || '',
                status: 'offline',
                createdAt: firestore_2.FieldValue.serverTimestamp(),
                updatedAt: firestore_2.FieldValue.serverTimestamp(),
                lastSeenAt: firestore_2.FieldValue.serverTimestamp(),
            });
        }
    });
});
/* ========== forceLogoutDriver (callable) ========== */
exports.forceLogoutDriver = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const uid = String(d.uid || "").trim();
    await requireOperationalOperator(req);
    if (!uid) {
        throw new https_1.HttpsError("invalid-argument", "UID do motorista é obrigatório");
    }
    try {
        const auth = (0, auth_1.getAuth)();
        const db = (0, firestore_2.getFirestore)();
        await assertLegacyDriverAccountAllowed({ uid });
        // Revogar todos os tokens de refresh do usuário
        await auth.revokeRefreshTokens(uid);
        // Atualizar documento do usuário com timestamp de logout forçado e limpar deviceInfo
        await db.collection("users").doc(uid).update({
            forceLogoutAt: firestore_2.FieldValue.serverTimestamp(),
            status: "offline",
            deviceInfo: firestore_2.FieldValue.delete(),
        });
        return { ok: true, message: `Logout forçado para motorista ${uid} com sucesso.` };
    }
    catch (err) {
        if (err instanceof https_1.HttpsError)
            throw err;
        const error = err;
        const msg = error.message || "Falha ao forçar logout";
        if (error.code === "auth/user-not-found") {
            throw new https_1.HttpsError("not-found", `Usuário ${uid} não encontrado`);
        }
        throw new https_1.HttpsError("internal", msg);
    }
});
/* ========== syncAuthUsers (callable) ========== */
exports.syncAuthUsers = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    const d = req.data || {};
    const email = String(d.email || "").trim().toLowerCase();
    if (!email) {
        throw new https_1.HttpsError("invalid-argument", "O email é obrigatório.");
    }
    const auth = (0, auth_1.getAuth)();
    const db = (0, firestore_2.getFirestore)();
    try {
        const callerUid = req.auth?.uid;
        if (!callerUid) {
            throw new https_1.HttpsError("unauthenticated", "Usuário não autenticado");
        }
        // O botao de sincronizar serve para a pessoa reparar o PROPRIO cadastro.
        // Sincronizar o de outra pessoa e operacao administrativa.
        const caller = await auth.getUser(callerUid);
        if ((caller.email || "").toLowerCase() !== email) {
            await assertAuthorizedRole(callerUid, "Apenas administradores, sócios e gestores podem sincronizar outro usuário");
        }
        const userRecord = await auth.getUserByEmail(email);
        const userRef = db.collection("users").doc(userRecord.uid);
        const existing = (await userRef.get()).data();
        const patch = (0, sync_user_1.buildSyncPatch)({
            email,
            currentRole: existing?.role,
            currentDisplayName: existing?.displayName,
            authDisplayName: userRecord.displayName,
        });
        await userRef.set({
            ...patch,
            email: userRecord.email,
            updatedAt: firestore_2.FieldValue.serverTimestamp()
        }, { merge: true });
        return {
            ok: true,
            synced: 1,
            uid: userRecord.uid,
            role: existing?.role ?? patch.role,
        };
    }
    catch (error) {
        if (error instanceof https_1.HttpsError) {
            throw error;
        }
        console.error(`Failed to sync user ${email}:`, error);
        if (error.code === 'auth/user-not-found') {
            throw new https_1.HttpsError("not-found", `Usuário com email ${email} não encontrado.`);
        }
        const msg = error instanceof Error ? error.message : "Falha ao sincronizar usuário.";
        throw new https_1.HttpsError("internal", msg);
    }
});
/* ========== cleanupOfflineDrivers (scheduled) ========== */
// Função scheduled que roda a cada 2 minutos para marcar motoristas inativos como offline
exports.cleanupOfflineDrivers = functionsV1
    .region("southamerica-east1")
    .pubsub.schedule("every 2 minutes")
    .onRun(async () => {
    const db = (0, firestore_2.getFirestore)();
    const now = new Date();
    const twoMinutesAgo = new Date(now.getTime() - 2 * 60 * 1000);
    try {
        // Buscar motoristas online com lastSeenAt antigo
        const staleDrivers = await db
            .collection("users")
            .where("role", "==", "driver")
            .where("status", "in", ["online", "available"])
            .where("lastSeenAt", "<", twoMinutesAgo)
            .get();
        if (staleDrivers.empty) {
            console.log("✅ Nenhum motorista stale encontrado");
            return null;
        }
        // Atualizar em batch
        const batch = db.batch();
        staleDrivers.docs.forEach((doc) => {
            batch.update(doc.ref, { status: "offline" });
            console.log(`📴 Marcando motorista ${doc.id} como offline`);
        });
        await batch.commit();
        console.log(`✅ ${staleDrivers.size} motorista(s) marcado(s) como offline`);
        return null;
    }
    catch (error) {
        console.error("❌ Erro ao limpar motoristas offline:", error);
        return null;
    }
});
/* ========== forceCleanupOfflineDrivers (callable) ========== */
// Função callable para limpeza manual de motoristas offline
exports.forceCleanupOfflineDrivers = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    await assertAuthorizedRole(req.auth?.uid, "Apenas administradores, sócios e gestores podem atualizar o status dos motoristas");
    const db = (0, firestore_2.getFirestore)();
    const now = new Date();
    const twoMinutesAgo = new Date(now.getTime() - 2 * 60 * 1000);
    // Buscar todos os motoristas para filtragem em memória (evita problemas de índice)
    const allDrivers = await db
        .collection("users")
        .where("role", "==", "driver")
        .get();
    const driversToUpdate = [];
    allDrivers.docs.forEach((doc) => {
        const data = doc.data();
        const lastSeen = data.lastSeenAt?.toDate();
        const status = data.status;
        if ((status === "online" || status === "available") && lastSeen && lastSeen < twoMinutesAgo) {
            driversToUpdate.push(doc.id);
        }
    });
    if (driversToUpdate.length === 0) {
        return { ok: true, updated: 0, message: "Nenhum motorista precisava ser atualizado" };
    }
    const batch = db.batch();
    driversToUpdate.forEach((docId) => {
        batch.update(db.collection("users").doc(docId), { status: "offline" });
    });
    await batch.commit();
    return {
        ok: true,
        updated: driversToUpdate.length,
        message: `${driversToUpdate.length} motorista(s) marcado(s) como offline`
    };
});
/* ========== generateDriverImpersonationToken (callable) ========== */
// Gera um custom token do Firebase para permitir que admins testem a interface do motorista
exports.generateDriverImpersonationToken = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const driverId = String(d.driverId || "").trim();
    // Verificar autenticação
    const authContext = req.auth;
    if (!authContext) {
        throw new https_1.HttpsError("unauthenticated", "Usuário não autenticado");
    }
    if (!driverId) {
        throw new https_1.HttpsError("invalid-argument", "ID do motorista é obrigatório");
    }
    try {
        const auth = (0, auth_1.getAuth)();
        const db = (0, firestore_2.getFirestore)();
        // Verificar permissão do admin (apenas admin, socio ou gestor)
        const adminDoc = await db.collection("users").doc(authContext.uid).get();
        const adminData = adminDoc.data();
        const adminRole = adminData?.role || "";
        if (!["admin", "socio", "gestor"].includes(adminRole)) {
            throw new https_1.HttpsError("permission-denied", "Apenas administradores podem testar como motorista");
        }
        // Verificar que o driverId existe e é motorista
        const driverDoc = await db.collection("users").doc(driverId).get();
        if (!driverDoc.exists) {
            throw new https_1.HttpsError("not-found", "Motorista não encontrado");
        }
        const driverData = driverDoc.data();
        if (driverData?.role !== "driver") {
            throw new https_1.HttpsError("invalid-argument", "O usuário especificado não é um motorista");
        }
        await assertLegacyDriverAccountAllowed({ uid: driverId });
        // Criar custom token para o motorista
        const customToken = await auth.createCustomToken(driverId);
        // Registrar ação de impersonação para auditoria
        await db.collection("auditLogs").add({
            action: "driver_impersonation",
            adminId: authContext.uid,
            adminEmail: adminData?.email || "",
            adminName: adminData?.displayName || adminData?.email || "",
            driverId: driverId,
            driverEmail: driverData?.email || "",
            driverName: driverData?.displayName || driverData?.email || "",
            timestamp: firestore_2.FieldValue.serverTimestamp(),
            userAgent: req.rawRequest?.headers["user-agent"] || "unknown",
            expiresAt: new Date(Date.now() + 3600000), // 1 hora
        });
        console.log(`🧪 Admin ${authContext.uid} gerou token de impersonação para motorista ${driverId}`);
        return {
            ok: true,
            token: customToken,
            driverName: driverData?.displayName || driverData?.email || "",
            driverEmail: driverData?.email || "",
            expiresAt: new Date(Date.now() + 3600000).toISOString(), // 1 hora
        };
    }
    catch (err) {
        const error = err;
        if (error instanceof https_1.HttpsError)
            throw error;
        const msg = error.message || "Falha ao gerar token de impersonação";
        console.error("❌ Erro ao gerar token de impersonação:", error);
        throw new https_1.HttpsError("internal", msg);
    }
});
/* ========== autoCompleteRoutes (scheduled) ========== */
// Função scheduled que roda a cada 30 minutos para finalizar automaticamente
// rotas paradas ha mais de 48h (desde a plannedDate ou, se foi reaberta, desde
// a reabertura) sem serem concluídas pelo motorista
exports.autoCompleteRoutes = functionsV1
    .region("southamerica-east1")
    .pubsub.schedule("every 30 minutes")
    .onRun(async () => {
    const db = (0, firestore_2.getFirestore)();
    const now = new Date();
    const cutoff = new Date(now.getTime() - 48 * 60 * 60 * 1000);
    try {
        // Buscar rotas anteriores ao corte e filtrar os status em memória para
        // não depender de índice composto na rotina agendada.
        const candidateRoutes = await db
            .collection("routes")
            .where("plannedDate", "<", cutoff)
            .get();
        // O relogio das 48h parte do mais recente entre plannedDate e a ultima
        // reabertura: sem isso o robo refecharia, na proxima rodada, uma rota
        // antiga que o admin acabou de reabrir.
        const staleRoutes = {
            docs: candidateRoutes.docs.filter((routeDoc) => (0, route_reopen_1.isEligibleForAutoCompletion)(routeDoc.data(), cutoff.getTime())),
        };
        if (staleRoutes.docs.length === 0) {
            console.log("✅ Nenhuma rota para auto-finalizar");
            return null;
        }
        // Atualizar status em batch
        const batch = db.batch();
        const affectedServiceIds = new Set();
        const proofs = await db.getAll(...staleRoutes.docs.map((routeDoc) => db.collection("rotaEarningRouteEvidence").doc(routeDoc.id)));
        staleRoutes.docs.forEach((routeDoc, index) => {
            const routeData = routeDoc.data();
            const update = {
                status: "completed_auto",
                autoCompletedAt: firestore_2.FieldValue.serverTimestamp(),
            };
            // Rota inteiramente percorrida = servico prestado, faltou so o clique de
            // encerrar no app. Ela precisa de `completedAt` para entrar no pagamento,
            // e a data certa e o fim REAL do trabalho (ultima parada resolvida) --
            // nunca a hora do robo, que roda ate 48h depois e jogaria a rota no
            // periodo de pagamento errado. Rota abandonada segue SEM `completedAt`
            // e, portanto, fora do pagamento.
            const desfecho = (0, auto_completion_1.resolveAutoCompletion)(routeData.stops ?? []);
            if (desfecho.worked) {
                update.completedAt = desfecho.finishedAt;
                const start = proofs[index].data()?.start;
                const completion = (0, earnings_source_adapter_1.protectCompletion)({ ...routeData, ...update, earningsSourceStart: start }, "auto-server-v1");
                if (completion)
                    batch.set(proofs[index].ref, { completion }, { merge: true });
            }
            batch.update(routeDoc.ref, update);
            if (routeData.serviceId) {
                affectedServiceIds.add(routeData.serviceId);
            }
            console.log(`⏰ Auto-finalizando rota ${routeDoc.id} ` +
                (desfecho.worked ?
                    "(percorrida por inteiro: completedAt = fim do trabalho)" :
                    `(nao prestada: ${desfecho.reason})`));
        });
        await batch.commit();
        console.log(`✅ ${staleRoutes.docs.length} rota(s) auto-finalizada(s)`);
        for (const serviceId of affectedServiceIds) {
            try {
                await reconcileServiceProgress(serviceId);
            }
            catch (serviceError) {
                console.error(`❌ Erro ao reconciliar serviço ${serviceId}:`, serviceError);
            }
        }
        // Após o batch: enviar FCM ao motorista e gravar activity log para cada rota
        const messaging = (0, messaging_1.getMessaging)();
        for (const routeDoc of staleRoutes.docs) {
            const routeData = routeDoc.data();
            const routeId = routeDoc.id;
            const routeCode = routeData.code || routeId;
            const driverId = routeData.driverId;
            // 1. Gravar activity log
            try {
                await db.collection("activity_log").add({
                    timestamp: firestore_2.FieldValue.serverTimestamp(),
                    eventType: "route_auto_completed",
                    userId: "system",
                    userName: "Sistema",
                    entityType: "route",
                    entityId: routeId,
                    entityCode: routeCode,
                    serviceId: routeData.serviceId || null,
                    serviceCode: routeData.serviceCode || null,
                    routeId: routeId,
                    routeCode: routeCode,
                    action: `Rota ${routeCode} finalizada automaticamente após 48h sem conclusão pelo motorista`,
                    changes: [
                        {
                            field: "status",
                            oldValue: routeData.status,
                            newValue: "completed_auto",
                            fieldLabel: "Status",
                        },
                    ],
                    metadata: {
                        driverId: driverId || null,
                        driverName: routeData.driverInfo?.name || null,
                    },
                });
            }
            catch (logError) {
                console.error(`❌ Erro ao gravar log para rota ${routeId}:`, logError);
            }
            // 2. Enviar FCM ao motorista (se tiver driverId e token)
            if (!driverId)
                continue;
            try {
                const driverDoc = await db.collection("users").doc(driverId).get();
                const fcmToken = driverDoc.data()?.fcmToken;
                if (!fcmToken)
                    continue;
                const notificationTitle = "Rota finalizada automaticamente";
                const notificationBody = "Sua rota foi encerrada pelo sistema pois o prazo expirou.";
                const message = {
                    data: {
                        routeId,
                        type: "route_auto_completed",
                        title: notificationTitle,
                        body: notificationBody,
                        notificationTitle,
                        notificationBody,
                    },
                    token: fcmToken,
                    android: {
                        priority: "high",
                    },
                    webpush: {
                        notification: {
                            title: notificationTitle,
                            body: notificationBody,
                            icon: "/icons/pwa-192.png",
                            badge: "/icons/pwa-192.png",
                            requireInteraction: false,
                            tag: `auto_completed_${routeId}`,
                        },
                        fcmOptions: {
                            link: "/my-routes",
                        },
                    },
                };
                const deliverable = await (0, driver_push_1.driverPushMessage)(db, driverId, driverDoc.data(), message);
                if (deliverable)
                    await messaging.send(deliverable);
                console.log(`✅ Notificação de auto-finalização enviada ao motorista ${driverId}`);
            }
            catch (notifError) {
                console.error(`❌ Erro ao notificar motorista ${driverId}:`, notifError);
            }
        }
        return null;
    }
    catch (error) {
        console.error("❌ Erro na auto-finalização de rotas:", error);
        return null;
    }
});
/* ========== resendRouteToDriver (callable) ========== */
// Reenvia uma rota auto-finalizada ao motorista original, voltando o status para 'dispatched'
exports.resendRouteToDriver = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    const auth = await requireOperationalOperator(req, ["admin", "socio"]);
    const userData = auth.profile;
    if (!routeId)
        throw new https_1.HttpsError("invalid-argument", "ID da rota é obrigatório");
    try {
        const db = (0, firestore_2.getFirestore)();
        // Buscar a rota
        const routeDoc = await db.collection("routes").doc(routeId).get();
        if (!routeDoc.exists) {
            throw new https_1.HttpsError("not-found", "Rota não encontrada");
        }
        const routeData = routeDoc.data();
        // Verificar que a rota está com status completed_auto
        if (routeData?.status !== "completed_auto") {
            throw new https_1.HttpsError("failed-precondition", "Apenas rotas finalizadas automaticamente podem ser reenviadas");
        }
        // Verificar que a rota tem motorista atribuído
        const driverId = routeData.driverId;
        if (!driverId) {
            throw new https_1.HttpsError("failed-precondition", "A rota não possui motorista atribuído");
        }
        const driverName = routeData.driverInfo?.name || driverId;
        const routeCode = routeData.code || routeId;
        const adminName = userData?.displayName || userData?.email || auth.uid;
        // Atualizar status da rota para dispatched
        await db.collection("routes").doc(routeId).update({
            status: "dispatched",
            resentAt: firestore_2.FieldValue.serverTimestamp(),
            resentBy: auth.uid,
        });
        if (routeData?.serviceId) {
            await reconcileServiceProgress(routeData.serviceId);
        }
        // Gravar activity log
        try {
            await db.collection("activity_log").add({
                timestamp: firestore_2.FieldValue.serverTimestamp(),
                eventType: "route_resent",
                userId: auth.uid,
                userName: adminName,
                entityType: "route",
                entityId: routeId,
                entityCode: routeCode,
                serviceId: routeData.serviceId || null,
                serviceCode: routeData.serviceCode || null,
                routeId: routeId,
                routeCode: routeCode,
                action: `Rota ${routeCode} reenviada ao motorista ${driverName} pelo administrador`,
                changes: [
                    {
                        field: "status",
                        oldValue: "completed_auto",
                        newValue: "dispatched",
                        fieldLabel: "Status",
                    },
                ],
                metadata: {
                    driverId,
                    driverName,
                },
            });
        }
        catch (logError) {
            console.error("❌ Erro ao gravar log de reenvio:", logError);
        }
        // Enviar FCM ao motorista
        try {
            const driverDoc = await db.collection("users").doc(driverId).get();
            const fcmToken = driverDoc.data()?.fcmToken;
            if (fcmToken) {
                const messaging = (0, messaging_1.getMessaging)();
                const notificationTitle = "Rota reenviada";
                const notificationBody = "Uma rota foi reenviada para você. Acesse o app para visualizá-la.";
                const message = {
                    data: {
                        routeId,
                        type: "route_resent",
                        title: notificationTitle,
                        body: notificationBody,
                        notificationTitle,
                        notificationBody,
                    },
                    token: fcmToken,
                    android: {
                        priority: "high",
                    },
                    webpush: {
                        notification: {
                            title: notificationTitle,
                            body: notificationBody,
                            icon: "/icons/pwa-192.png",
                            badge: "/icons/pwa-192.png",
                            requireInteraction: true,
                            tag: `resent_${routeId}`,
                        },
                        fcmOptions: {
                            link: `/my-routes/${routeId}`,
                        },
                    },
                };
                const deliverable = await (0, driver_push_1.driverPushMessage)(db, driverId, driverDoc.data(), message);
                if (deliverable)
                    await messaging.send(deliverable);
                console.log(`✅ Notificação de reenvio enviada ao motorista ${driverId}`);
            }
        }
        catch (notifError) {
            console.error(`❌ Erro ao notificar motorista no reenvio:`, notifError);
        }
        return { ok: true, message: "Rota reenviada ao motorista com sucesso." };
    }
    catch (error) {
        if (error instanceof https_1.HttpsError)
            throw error;
        const msg = error.message || "Falha ao reenviar rota.";
        throw new https_1.HttpsError("internal", `Erro: ${msg}`);
    }
});
/* ========== reopenRoute (callable) ========== */
// Reabre uma rota finalizada (completed pelo motorista OU completed_auto pelo
// robo) e a devolve ao motorista. As regras vivem em ./route-reopen.
exports.reopenRoute = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const d = req.data || {};
    const routeId = String(d.routeId || "").trim();
    const reason = String(d.reason || "").trim();
    // Mesma porta de entrada das demais acoes operacionais desta base: sessao
    // Firebase propria (nunca token customizado de impersonacao), operador
    // ativo e papel admin/socio.
    const auth = await requireOperationalOperator(req, ["admin", "socio"]);
    const userData = auth.profile;
    if (!routeId) {
        throw new https_1.HttpsError("invalid-argument", "ID da rota é obrigatório");
    }
    if (reason.length < route_reopen_1.MIN_REOPEN_REASON_LENGTH) {
        throw new https_1.HttpsError("invalid-argument", `Informe o motivo da reabertura (mínimo ${route_reopen_1.MIN_REOPEN_REASON_LENGTH} caracteres)`);
    }
    const db = (0, firestore_2.getFirestore)();
    const adminName = userData?.displayName || userData?.email || auth.uid;
    const routeRef = db.collection("routes").doc(routeId);
    try {
        // Transacao: o motorista (ou o robo) pode mexer na rota no mesmo instante.
        const outcome = await db.runTransaction(async (tx) => {
            const routeSnap = await tx.get(routeRef);
            if (!routeSnap.exists) {
                throw new https_1.HttpsError("not-found", "Rota não encontrada");
            }
            const route = routeSnap.data();
            const paymentsSnap = await tx.get(db.collection("driverPayments").where("routeId", "==", routeId));
            const payments = paymentsSnap.docs.map((p) => ({
                id: p.id,
                status: p.data().status,
            }));
            const decision = (0, route_reopen_1.resolveReopen)(route, payments);
            if (!decision.ok) {
                throw new https_1.HttpsError("failed-precondition", route_reopen_1.REOPEN_REFUSAL_MESSAGES[decision.reason]);
            }
            // Pagamento pendente fica valido, mas o financeiro precisa saber que a
            // rota vai ser finalizada de novo e o calculo pode mudar.
            const quando = new Date().toLocaleString("pt-BR", {
                timeZone: "America/Sao_Paulo",
            });
            for (const payment of paymentsSnap.docs) {
                if (!decision.pendingPaymentIds.includes(payment.id))
                    continue;
                const notaAnterior = payment.data().notes;
                tx.update(payment.ref, {
                    notes: `${notaAnterior ? `${notaAnterior}\n` : ""}` +
                        `Rota reaberta em ${quando}: recalcular este pagamento ` +
                        "após a nova finalização.",
                    routeReopenedAt: firestore_2.FieldValue.serverTimestamp(),
                    updatedAt: firestore_2.FieldValue.serverTimestamp(),
                });
            }
            tx.update(routeRef, {
                status: decision.targetStatus,
                reopenedAt: firestore_2.FieldValue.serverTimestamp(),
                reopenedBy: auth.uid,
                reopenReason: reason,
                reopenCount: firestore_2.FieldValue.increment(1),
                reopenHistory: firestore_2.FieldValue.arrayUnion((0, route_reopen_1.buildReopenHistoryEntry)(route, {
                    at: firestore_2.Timestamp.now(),
                    by: auth.uid,
                    reason,
                })),
                completedAt: firestore_2.FieldValue.delete(),
                autoCompletedAt: firestore_2.FieldValue.delete(),
                completedBy: firestore_2.FieldValue.delete(),
            });
            return {
                route,
                fromStatus: String(route.status),
                targetStatus: decision.targetStatus,
                hasPendingPayment: decision.pendingPaymentIds.length > 0,
            };
        });
        const { route, fromStatus, targetStatus, hasPendingPayment } = outcome;
        const driverId = route.driverId;
        const driverName = route.driverInfo?.name || driverId;
        const routeCode = route.code || routeId;
        // Daqui em diante e "melhor esforco": a rota ja foi reaberta.
        if (route.serviceId) {
            try {
                await reconcileServiceProgress(route.serviceId);
            }
            catch (serviceError) {
                console.error(`❌ Erro ao reconciliar serviço ${route.serviceId}:`, serviceError);
            }
        }
        try {
            await db.collection("activity_log").add({
                timestamp: firestore_2.FieldValue.serverTimestamp(),
                eventType: "route_reopened",
                userId: auth.uid,
                userName: adminName,
                entityType: "route",
                entityId: routeId,
                entityCode: routeCode,
                serviceId: route.serviceId || null,
                serviceCode: route.serviceCode || null,
                routeId: routeId,
                routeCode: routeCode,
                action: `Rota ${routeCode} reaberta por ${adminName} ` +
                    `(motorista ${driverName}). Motivo: ${reason}`,
                changes: [
                    {
                        field: "status",
                        oldValue: fromStatus,
                        newValue: targetStatus,
                        fieldLabel: "Status",
                    },
                ],
                metadata: { driverId, driverName, reason },
            });
        }
        catch (logError) {
            console.error("❌ Erro ao gravar log de reabertura:", logError);
        }
        try {
            const driverDoc = await db.collection("users").doc(driverId).get();
            const fcmToken = driverDoc.data()?.fcmToken;
            if (fcmToken) {
                const notificationTitle = "Rota reaberta";
                const notificationBody = "Uma rota foi reaberta para você. Acesse o app para concluí-la.";
                const message = {
                    data: {
                        routeId,
                        type: "route_reopened",
                        title: notificationTitle,
                        body: notificationBody,
                        notificationTitle,
                        notificationBody,
                    },
                    token: fcmToken,
                    android: { priority: "high" },
                    webpush: {
                        notification: {
                            title: notificationTitle,
                            body: notificationBody,
                            icon: "/icons/pwa-192.png",
                            badge: "/icons/pwa-192.png",
                            requireInteraction: true,
                            tag: `reopened_${routeId}`,
                        },
                        fcmOptions: { link: `/my-routes/${routeId}` },
                    },
                };
                const deliverable = await (0, driver_push_1.driverPushMessage)(db, driverId, driverDoc.data(), message);
                if (deliverable)
                    await (0, messaging_1.getMessaging)().send(deliverable);
            }
        }
        catch (notifError) {
            console.error("❌ Erro ao notificar motorista na reabertura:", notifError);
        }
        return {
            ok: true,
            targetStatus,
            hasPendingPayment,
            message: "Rota reaberta com sucesso.",
        };
    }
    catch (error) {
        if (error instanceof https_1.HttpsError)
            throw error;
        const msg = error.message || "Falha ao reabrir a rota.";
        throw new https_1.HttpsError("internal", `Erro: ${msg}`);
    }
});
/* ========== forceCompleteService (callable) ========== */
// Função para forçar conclusão de um serviço completo (serviço + todas as rotas)
// Disponível apenas para admins
exports.forceCompleteService = (0, https_1.onCall)({ region: "southamerica-east1" }, async (req) => {
    await assertLegacyRotaStaffEnabled(req);
    const authContext = await requireOperationalOperator(req, ["admin", "socio"]);
    const { serviceId } = req.data;
    const db = (0, firestore_2.getFirestore)();
    const userData = authContext.profile;
    try {
        if (!serviceId || typeof serviceId !== "string") {
            throw new https_1.HttpsError("invalid-argument", "serviceId deve ser fornecido");
        }
        // Buscar o serviço
        const serviceDoc = await db.collection("services").doc(serviceId).get();
        if (!serviceDoc.exists) {
            throw new https_1.HttpsError("not-found", "Serviço não encontrado");
        }
        const serviceData = serviceDoc.data();
        const serviceCode = serviceData?.code || serviceId;
        const adminName = userData?.displayName || userData?.email || authContext.uid;
        // Verificar se o serviço tem mais de 48 horas desde a criação
        if (serviceData?.createdAt) {
            const createdDate = serviceData.createdAt.toDate();
            const now = new Date();
            const hoursSinceCreation = (now.getTime() - createdDate.getTime()) / (1000 * 60 * 60);
            if (hoursSinceCreation < 48) {
                throw new https_1.HttpsError("failed-precondition", `O serviço deve ter pelo menos 48 horas de criação para ser forçadamente concluído. Horas desde criação: ${hoursSinceCreation.toFixed(1)}h`);
            }
        }
        // Buscar todas as rotas do serviço
        const serviceRoutes = await db
            .collection("routes")
            .where("serviceId", "==", serviceId)
            .get();
        // Atualizar todas as rotas para completed_auto em batch
        const batch = db.batch();
        let completedRoutesCount = 0;
        serviceRoutes.docs.forEach((routeDoc) => {
            const routeData = routeDoc.data();
            // Só atualizar se não estiver concluída
            if (routeData.status !== "completed" && routeData.status !== "completed_auto") {
                batch.update(routeDoc.ref, {
                    status: "completed_auto",
                    autoCompletedAt: firestore_2.FieldValue.serverTimestamp(),
                    forceCompletedBy: authContext.uid,
                });
                completedRoutesCount++;
            }
        });
        // Atualizar o serviço para completed
        batch.update(serviceDoc.ref, {
            status: "completed",
            completedAt: firestore_2.FieldValue.serverTimestamp(),
            forceCompletedBy: authContext.uid,
            stats: {
                ...serviceData?.stats,
                completedRoutes: serviceRoutes.size,
                completedDeliveries: serviceData?.stats?.totalDeliveries || 0,
            },
        });
        await batch.commit();
        // Gravar activity log
        try {
            await db.collection("activity_log").add({
                timestamp: firestore_2.FieldValue.serverTimestamp(),
                eventType: "service_force_completed",
                userId: authContext.uid,
                userName: adminName,
                entityType: "service",
                entityId: serviceId,
                entityCode: serviceCode,
                serviceId: serviceId,
                serviceCode: serviceCode,
                action: `Serviço ${serviceCode} e suas ${completedRoutesCount} rotas foram forçadamente concluídos pelo administrador`,
                changes: [
                    {
                        field: "status",
                        oldValue: serviceData?.status,
                        newValue: "completed",
                        fieldLabel: "Status",
                    },
                ],
                metadata: {
                    totalRoutes: serviceRoutes.size,
                    routesCompleted: completedRoutesCount,
                },
            });
        }
        catch (logError) {
            console.error("❌ Erro ao gravar log de conclusão forçada:", logError);
        }
        console.log(`✅ Serviço ${serviceCode} e ${completedRoutesCount} rotas forçadamente concluídos por ${adminName}`);
        return {
            ok: true,
            message: `Serviço ${serviceCode} e ${completedRoutesCount} rota(s) concluídos com sucesso.`,
            completedRoutes: completedRoutesCount,
        };
    }
    catch (error) {
        if (error instanceof https_1.HttpsError)
            throw error;
        const msg = error.message || "Falha ao forçar conclusão do serviço.";
        throw new https_1.HttpsError("internal", `Erro: ${msg}`);
    }
});
exports.captureRotaEarnings = (0, firestore_1.onDocumentWritten)({ document: "routes/{routeId}", region: "southamerica-east1", retry: true, serviceAccount: earningsBridgeAccount }, async (event) => {
    await (0, earnings_source_bridge_1.captureFinancialRoute)(event.params.routeId, event.data?.before, event.data?.after, event.time);
});
exports.retryRotaEarnings = (0, scheduler_1.onSchedule)({ schedule: "every 2 minutes", region: "southamerica-east1", timeoutSeconds: 120, maxInstances: 1, serviceAccount: earningsBridgeAccount }, async () => { await (0, earnings_source_bridge_1.retryCapturedFinancialRoutes)(); });
exports.reconcileRotaEarnings = (0, scheduler_1.onSchedule)({ schedule: "every 10 minutes", region: "southamerica-east1", timeoutSeconds: 540, maxInstances: 1, serviceAccount: earningsBridgeAccount }, async () => { await (0, earnings_source_bridge_1.reconcileFinancialRoutes)(); });
const rotaBoardTriggerOptions = { region: "southamerica-east1", retry: true, serviceAccount: earningsBridgeAccount };
exports.captureRotaBoardRoutes = (0, firestore_1.onDocumentWritten)({ ...rotaBoardTriggerOptions, document: "routes/{documentId}" }, (event) => (0, route_board_bridge_1.captureRouteBoardChange)("routes", event));
exports.captureRotaBoardServices = (0, firestore_1.onDocumentWritten)({ ...rotaBoardTriggerOptions, document: "services/{documentId}" }, (event) => (0, route_board_bridge_1.captureRouteBoardChange)("services", event));
exports.captureRotaBoardNotices = (0, firestore_1.onDocumentWritten)({ ...rotaBoardTriggerOptions, document: "routeChangeNotifications/{documentId}" }, (event) => (0, route_board_bridge_1.captureRouteBoardChange)("routeChangeNotifications", event));
exports.retryRotaBoardMirror = (0, scheduler_1.onSchedule)({ schedule: "* * * * *", region: "southamerica-east1", timeoutSeconds: 60, maxInstances: 1, serviceAccount: earningsBridgeAccount }, route_board_bridge_1.retryRouteBoardMirror);
//# sourceMappingURL=index.js.map