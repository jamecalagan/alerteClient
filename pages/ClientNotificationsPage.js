import React, { useEffect, useState } from "react";
import {
    View,
    Text,
    StyleSheet,
    FlatList,
    TextInput,
    TouchableOpacity,
    Linking,
    Image,
    ActivityIndicator,
    StatusBar,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import { supabase } from "../supabaseClient";
import { useRoute, useNavigation } from "@react-navigation/native";
import AlertBox from "../components/AlertBox";
import CustomAlert from "../components/CustomAlert";
import BackButton from "../components/BackButton";
export default function ClientNotificationsPage() {
    const [lastNotified, setLastNotified] = useState([]);
    const [notifications, setNotifications] = useState([]);
    const [filtered, setFiltered] = useState([]);
    const [searchText, setSearchText] = useState("");
    const [filterType, setFilterType] = useState("all");
    const [currentPage, setCurrentPage] = useState(1);
    const itemsPerPage = 3;
    const [messageMap, setMessageMap] = useState({});
    const [customTemplates, setCustomTemplates] = useState([]);
    const [newTemplate, setNewTemplate] = useState("");
    const route = useRoute();
    const [selectedClientId, setSelectedClientId] = useState(null);
    const [filteredItems, setFilteredItems] = useState([]);
    const [alertVisible, setAlertVisible] = useState(false);
    const [alertTitle, setAlertTitle] = useState("");
    const [alertMessage, setAlertMessage] = useState("");
    const [urgentCount, setUrgentCount] = useState(0);
    const [reviewConfirmItem, setReviewConfirmItem] = useState(null);
    const [uploadingScreenshotId, setUploadingScreenshotId] = useState(null);

    const showAlert = (title, message) => {
        setAlertTitle(title);
        setAlertMessage(message);
        setAlertVisible(true);
    };

    const navigation = useNavigation();

    const defaultTemplates = [
        "Bonjour, votre {type} est prêt(e). N'oubliez pas le bon de restitution, merci",
        "Merci de nous rappeler concernant votre {type}.",
        "Votre {type} est disponible en boutique.",
        // Panne non résolue + proposition de reprise pour pièces (validé le 22/12/2026, reprise 50 €)
        // {type} n'est remplacé qu'une seule fois (replace) : ne le mettre qu'une fois dans le texte
        "Bonjour, malgré plusieurs tests et tentatives, nous n'avons malheureusement pas réussi à remettre votre {type} en marche : la panne se situe sur la carte mère et nous ne pouvons pas vous garantir une réparation fiable. Nous en sommes sincèrement désolés. Comme la panne n'a pas pu être résolue, vous n'avez rien à régler. Si vous le souhaitez, nous pouvons aussi vous la reprendre pour pièces, à 50 €. Sinon, elle est disponible en boutique du lundi au vendredi. Nous restons à votre disposition au 01 41 60 18 18.",
        "⚠️ Bonjour, votre matériel est prêt depuis plus de 30 jours. Sans récupération rapide, des frais de stockage seront appliqués. Passé ce délai, il sera considéré comme abandonné et pourra faire l’objet d’une destruction.",
    ];

    const templates = [...defaultTemplates, ...customTemplates];
    useEffect(() => {
        if (selectedClientId) {
            setFiltered(notifications.filter((c) => c.id === selectedClientId));
        } else {
            applyFilters();
        }
    }, [notifications, selectedClientId]);

    useEffect(() => {
        fetchNotifications().then(() => {
            setTimeout(() => {
                const now = new Date();
                const urgents = notifications.filter((item) => {
                    if (!item.notifiedat) return false;
                    const d = new Date(item.notifiedat);
                    const days = (now - d) / (1000 * 60 * 60 * 24);
                    return (
                        (item.status === "Réparé" ||
                            item.status === "Non réparable") &&
                        days > 30
                    );
                });
                if (urgents.length > 0) {
                    setUrgentCount(urgents.length);
                }
            }, 1000);
        });
        fetchLastNotified();
    }, []);
    useEffect(() => {
        if (route.params?.clientId) {
            setSelectedClientId(route.params.clientId);
        }
    }, [route.params]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchText, filterType]);

    useEffect(() => {
        applyFilters();
    }, [notifications, searchText, filterType, currentPage]);

    const fetchNotifications = async () => {
        const { data: interventions, error: error1 } = await supabase
            .from("interventions")
            .select("id, notifiedBy, notifiedat, notify_type, review_requested, client_id, deviceType, status, createdAt, client:client_id(id, name, phone)")

            .order("createdAt", { ascending: false });

        const { data: orders, error: error2 } = await supabase
            .from("orders")
            .select(
                "id, client_id, notified, client:client_id(id, name, phone)"
            )
            .order("createdat", { ascending: false });

        if (error1 || error2) {
            console.error("Erreur fetch:", error1 || error2);
            return;
        }

        const seen = new Set();
        const combined = [];

        // Statuts qui ferment une intervention (elle ne doit plus être
        // choisie comme représentante du client si une autre est encore
        // active) — ex: un client avec un écran "Non réparable" ancien ET
        // une PS5 "Réparé" récente doit être notifié pour la PS5, pas
        // l'écran.
        const CLOSED_STATUSES = new Set([
            "recupere", "restitue", "annule", "non reparable",
            "livre", "termine", "terminee", "archive", "archivee",
        ]);
        const normalizeStatus = (s) =>
            (s ?? "")
                .toString()
                .normalize("NFD")
                .replace(/\p{Diacritic}/gu, "")
                .trim()
                .toLowerCase();
        const isActiveStatus = (s) => !CLOSED_STATUSES.has(normalizeStatus(s));

        // Ajout des clients depuis interventions : on garde, pour chaque
        // client, l'intervention active la plus récente si elle existe,
        // sinon la plus récente tout court (au lieu de la première
        // rencontrée, qui pouvait être une vieille fiche déjà close).
        const byClient = new Map();
        interventions.forEach((inter) => {
            if (!inter.client) return;
            const key = `${inter.client.id}`;
            const current = byClient.get(key);
            if (!current) {
                byClient.set(key, inter);
                return;
            }
            const currentActive = isActiveStatus(current.status);
            const nextActive = isActiveStatus(inter.status);
            if (nextActive && !currentActive) {
                byClient.set(key, inter);
            } else if (nextActive === currentActive) {
                const currentDate = new Date(current.createdAt || 0).getTime();
                const nextDate = new Date(inter.createdAt || 0).getTime();
                if (nextDate > currentDate) byClient.set(key, inter);
            }
        });

        byClient.forEach((inter, key) => {
            seen.add(key);
            combined.push({
                id: inter.client.id,
                name: inter.client.name,
                phone: inter.client.phone,
                notifiedBy: inter.notifiedBy,
                notifiedat: inter.notifiedat,
                review_requested: inter.review_requested,
                intervention_id: inter.id,
                deviceType: inter.deviceType,
                status: inter.status || "Intervention",
            });
        });

        // Ajout des clients avec commandes (ou rattachement de la commande à
        // un client déjà présent via une intervention, pour que "Notifier"
        // puisse aussi marquer sa commande — sinon elle restait invisible et
        // n'était jamais mise à jour).
        orders.forEach((order) => {
            if (!order.client) return;
            const key = `${order.client.id}`;
            if (!seen.has(key)) {
                seen.add(key);
                combined.push({
                    id: order.client.id,
                    name: order.client.name,
                    phone: order.client.phone,
                    notifiedBy: order.notified ? "SMS" : null,
                    notifiedat: null,
                    intervention_id: null,
                    order_id: order.id,
                    deviceType: "Commande",
                    status: "Commande",
                });
            } else {
                const existing = combined.find((c) => String(c.id) === key);
                if (existing && !existing.order_id) {
                    existing.order_id = order.id;
                }
            }
        });

        const sorted = combined.sort((a, b) => a.name?.localeCompare(b.name));
        setNotifications(sorted);
    };

    const applyFilters = () => {
        let results = [...notifications];
        const now = new Date();

        if (filterType === "urgence") {
            results = results.filter((item) => {
                if (!item.notifiedat) return false;
                const d = new Date(item.notifiedat);
                const days = (now - d) / (1000 * 60 * 60 * 24);
                return (
                    (item.status === "Réparé" ||
                        item.status === "Non réparable") &&
                    days > 30
                );
            });
        } else if (filterType === "avis") {
            results = results.filter((item) => {
               
                return item.review_requested;
            });
        } else if (filterType !== "all") {
            results = results.filter((item) => {
                const n = item.notifiedBy || "";
                const normalized = n
                    .toLowerCase()
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .replace(/\s/g, "");
                return normalized.includes(filterType);
            });
        }

        if (selectedClientId) {
            results = results.filter((c) => c.id === selectedClientId);
        } else if (searchText.trim() !== "") {
            const lower = searchText.toLowerCase();
            results = results.filter(
                (item) =>
                    item.name?.toLowerCase().includes(lower) ||
                    item.phone?.toLowerCase().includes(lower) ||
                    item.deviceType?.toLowerCase().includes(lower)
            );
        }

        results.sort((a, b) => new Date(b.notifiedat) - new Date(a.notifiedat));
        setFilteredItems(results);

        const startIndex = (currentPage - 1) * itemsPerPage;
        const paginated = results.slice(startIndex, startIndex + itemsPerPage);
        setFiltered(paginated);
    };

    // Capture d'écran d'un échange SMS (ex: mot de passe renvoyé par le
    // client) : sélectionnée dans la galerie, uploadée comme une photo
    // supplémentaire de l'intervention (même mécanisme que sur la Home).
    const pickAndUploadScreenshot = async (client) => {
        if (!client.intervention_id) return;

        const permission =
            await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (permission.status !== "granted") {
            showAlert(
                "Permission requise",
                "Autorisez l'accès à la galerie pour ajouter une capture d'écran."
            );
            return;
        }

        const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ["images"],
            quality: 0.7,
            base64: false,
            allowsEditing: false,
        });
        if (result.canceled || !result.assets?.[0]?.uri) return;

        const asset = result.assets[0];
        const interventionId = client.intervention_id;
        setUploadingScreenshotId(client.id);

        try {
            const uriWithoutQuery = asset.uri.split("?")[0];
            const rawExtension =
                uriWithoutQuery.split(".").pop()?.toLowerCase() || "jpg";
            const allowedExtensions = ["jpg", "jpeg", "png", "webp"];
            const extension = allowedExtensions.includes(rawExtension)
                ? rawExtension
                : "jpg";
            const mimeType =
                asset.mimeType ||
                (extension === "png"
                    ? "image/png"
                    : extension === "webp"
                    ? "image/webp"
                    : "image/jpeg");

            const filePath = `supplementaires/${interventionId}/${Date.now()}.${extension}`;
            const file = {
                uri: asset.uri,
                name: filePath.split("/").pop(),
                type: mimeType,
            };

            const { error: uploadError } = await supabase.storage
                .from("images")
                .upload(filePath, file, {
                    cacheControl: "3600",
                    upsert: true,
                    contentType: mimeType,
                });
            if (uploadError) throw uploadError;

            const { data: publicUrlData } = supabase.storage
                .from("images")
                .getPublicUrl(filePath);
            const publicUrl = publicUrlData?.publicUrl || filePath;

            const { data: currentRow, error: readError } = await supabase
                .from("interventions")
                .select("product_photos")
                .eq("id", interventionId)
                .single();
            if (readError) throw readError;

            const nextPhotos = [
                ...(Array.isArray(currentRow?.product_photos)
                    ? currentRow.product_photos
                    : []),
                publicUrl,
            ];

            const { error: updateError } = await supabase
                .from("interventions")
                .update({ product_photos: nextPhotos })
                .eq("id", interventionId);
            if (updateError) throw updateError;

            showAlert(
                "Capture ajoutée",
                "La capture d'écran a été ajoutée à l'intervention."
            );
        } catch (error) {
            console.error("📷❌ Ajout capture SMS :", error);
            showAlert(
                "Erreur",
                error?.message || "Impossible d'ajouter la capture."
            );
        } finally {
            setUploadingScreenshotId(null);
        }
    };

    // Même chose pour un client qui n'a qu'une commande (pas d'intervention) :
    // la capture est rattachée à la commande (orders.order_photos).
    const pickAndUploadOrderScreenshot = async (client) => {
        if (!client.order_id) return;

        const permission =
            await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (permission.status !== "granted") {
            showAlert(
                "Permission requise",
                "Autorisez l'accès à la galerie pour ajouter une capture d'écran."
            );
            return;
        }

        const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ["images"],
            quality: 0.7,
            base64: false,
            allowsEditing: false,
        });
        if (result.canceled || !result.assets?.[0]?.uri) return;

        const asset = result.assets[0];
        const orderId = client.order_id;
        setUploadingScreenshotId(client.id);

        try {
            const uriWithoutQuery = asset.uri.split("?")[0];
            const rawExtension =
                uriWithoutQuery.split(".").pop()?.toLowerCase() || "jpg";
            const allowedExtensions = ["jpg", "jpeg", "png", "webp"];
            const extension = allowedExtensions.includes(rawExtension)
                ? rawExtension
                : "jpg";
            const mimeType =
                asset.mimeType ||
                (extension === "png"
                    ? "image/png"
                    : extension === "webp"
                    ? "image/webp"
                    : "image/jpeg");

            const filePath = `commandes/${orderId}/${Date.now()}.${extension}`;
            const file = {
                uri: asset.uri,
                name: filePath.split("/").pop(),
                type: mimeType,
            };

            const { error: uploadError } = await supabase.storage
                .from("images")
                .upload(filePath, file, {
                    cacheControl: "3600",
                    upsert: true,
                    contentType: mimeType,
                });
            if (uploadError) throw uploadError;

            const { data: publicUrlData } = supabase.storage
                .from("images")
                .getPublicUrl(filePath);
            const publicUrl = publicUrlData?.publicUrl || filePath;

            const { data: currentRow, error: readError } = await supabase
                .from("orders")
                .select("order_photos")
                .eq("id", orderId)
                .single();
            if (readError) throw readError;

            const nextPhotos = [
                ...(Array.isArray(currentRow?.order_photos)
                    ? currentRow.order_photos
                    : []),
                publicUrl,
            ];

            const { error: updateError } = await supabase
                .from("orders")
                .update({ order_photos: nextPhotos })
                .eq("id", orderId);
            if (updateError) throw updateError;

            showAlert(
                "Capture ajoutée",
                "La capture d'écran a été ajoutée à la commande."
            );
        } catch (error) {
            console.error("📷❌ Ajout capture SMS (commande) :", error);
            showAlert(
                "Erreur",
                error?.message || "Impossible d'ajouter la capture."
            );
        } finally {
            setUploadingScreenshotId(null);
        }
    };

    const notifyClient = async (client, method) => {
        const timestamp = new Date().toISOString();
        const updateFields = {
            notifiedBy: method === "sms" ? "SMS" : "Téléphone",
            notifiedat: timestamp,
        };

        let error;
        let rowsTouched = 0;

        if (!client.intervention_id && !client.order_id) {
            showAlert(
                "Erreur",
                "Aucune intervention ni commande identifiée pour ce client (order_id/intervention_id manquants)."
            );
            return;
        }

        if (client.intervention_id) {
            // ✅ Si intervention → mise à jour dans interventions
            const res = await supabase
                .from("interventions")
                .update(updateFields)
                .eq("id", client.intervention_id)
                .select("id");
            error = res.error;
            rowsTouched += res.data?.length || 0;
        }

        // ✅ Si ce client a aussi une commande en cours → la marquer notifiée
        // elle aussi (mise à jour ciblée sur cette commande précise, plus
        // fiable qu'un update sur tout le client_id).
        if (!error && client.order_id) {
            const res = await supabase
                .from("orders")
                .update({ notified: true })
                .eq("id", client.order_id)
                .select("id");
            error = res.error;
            rowsTouched += res.data?.length || 0;
        }

        if (!error && rowsTouched === 0) {
            console.error(
                "notifyClient: 0 ligne mise à jour",
                { intervention_id: client.intervention_id, order_id: client.order_id }
            );
            showAlert(
                "Erreur",
                `Aucune ligne mise à jour (intervention_id=${client.intervention_id || "—"}, order_id=${client.order_id || "—"}). Vérifiez les permissions ou l'existence de l'enregistrement.`
            );
            return;
        }

        if (!error) {
            const updatedClient = {
                ...client,
                ...updateFields,
                clientId: client.clientId || client.id,
            };

            setNotifications((prev) =>
                prev.map((n) => (n.id === client.id ? updatedClient : n))
            );

            setLastNotified((prev) => {
                const merged = [updatedClient, ...prev];
                const map = new Map();
                for (const c of merged) {
                    map.set(c.clientId, c);
                }
                return Array.from(map.values()).slice(0, 3);
            });

            showAlert("✅ Notification envoyée", `${client.name} a été notifié.`);
        } else {
            console.error("Erreur Supabase :", error.message);
            showAlert("Erreur", error.message);
        }
    };

    const fetchLastNotified = async () => {
        const { data, error } = await supabase
            .from("interventions")
            .select(
                "id, notifiedBy, notifiedat, client:client_id (id, name, phone)"
            )
            .not("notifiedat", "is", null)
            .order("notifiedat", { ascending: false }) // 🔥 tri par date descendante
            .limit(20); // on en récupère assez pour filtrer

        if (!error && data) {
            const seen = new Set();
            const uniqueClients = [];

            for (const item of data) {
                const clientId = item.client?.id;
                if (!clientId || seen.has(clientId)) continue;

                seen.add(clientId);
                uniqueClients.push({
                    intervention_id: item.id,
                    notifiedBy: item.notifiedBy,
                    notifiedat: item.notifiedat,
                    name: item.client.name,
                    clientId: clientId,
                });

                if (uniqueClients.length >= 3) break;
            }

            setLastNotified(uniqueClients);
        } else {
            console.error("Erreur fetchLastNotified:", error);
        }
    };

    const renderItem = ({ item }) => {
        const raw = messageMap[item.id] || templates[0];
        const type = item.deviceType || "appareil";
        const message = `${raw.replace("{type}", type)}\n\nAVENIR INFORMATIQUE`;
        const isNotified = !!item.notifiedBy;

        return (
            <View style={styles.card}>
                <View style={styles.headerRow}>
                    <View style={{ flex: 1 }}>
                        <Text style={styles.name}>{item.name}</Text>
                        <Text style={styles.phone}>{item.phone}</Text>
                        <Text style={styles.deviceType}>{item.deviceType}</Text>
                        {item.notifiedat &&
                            (item.status === "Réparé" ||
                                item.status === "Non réparable") &&
                            (new Date() - new Date(item.notifiedat)) /
                                (1000 * 60 * 60 * 24) >
                                30 && (
                                <Text style={styles.urgentBadge}>
                                    ⚠️ URGENT
                                </Text>
                            )}
                        {isNotified ? (
                            <View style={styles.methodRow}>
                                {item.review_requested && (
                                    <Text
                                        style={[
                                            styles.badge,
                                            {
                                                backgroundColor: "#fff3cd",
                                                color: "#856404",
                                            },
                                        ]}
                                    >
                                        ⭐ Avis
                                    </Text>
                                )}
{item.review_requested && (
  <TouchableOpacity
    onPress={() => {
      if (!item.review_responded) {
        setReviewConfirmItem(item);
      }
    }}
  >
    <Text
      style={[
        styles.badge,
        item.review_responded
          ? { backgroundColor: "#d4edda", color: "#155724" } // vert
          : { backgroundColor: "#eeeeee", color: "#888" }, // gris
      ]}
    >
      🌟
    </Text>
  </TouchableOpacity>
)}


                                {item.notifiedBy
                                    ?.toLowerCase()
                                    .includes("sms") && (
                                    <Text
                                        style={[
                                            styles.badge,
                                            {
                                                backgroundColor: "#cce5ff",
                                                color: "#004085",
                                            },
                                        ]}
                                    >
                                        📩 SMS
                                    </Text>
                                )}
                                {item.notifiedBy
                                    ?.toLowerCase()
                                    .includes("téléphone") && (
                                    <Text
                                        style={[
                                            styles.badge,
                                            {
                                                backgroundColor: "#d4edda",
                                                color: "#155724",
                                            },
                                        ]}
                                    >
                                        📞 Téléphone
                                    </Text>
                                )}
                            </View>
                        ) : (
                            <Text
                                style={{
                                    marginTop: 6,
                                    fontStyle: "italic",
                                    color: "#888",
                                }}
                            >
                                Non notifié
                            </Text>
                        )}

                        {/* ✅ Affiche date/heure de notification si dispo */}
                        {item.notifiedat && (
                            <Text
                                style={{
                                    fontSize: 13,
                                    color: "#555",
                                    marginTop: 4,
                                }}
                            >
                                🕒 Notifié le{" "}
                                {new Date(item.notifiedat).toLocaleDateString(
                                    "fr-FR"
                                )}{" "}
                                à{" "}
                                {new Date(item.notifiedat).toLocaleTimeString(
                                    "fr-FR",
                                    {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                        timeZone: "Europe/Paris", // ✅ Fuseau horaire forcé
                                    }
                                )}
                            </Text>
                        )}

                        <View style={styles.templateRow}>
                            {templates.map((tpl, idx) => (
                                <TouchableOpacity
                                    key={idx}
                                    onLongPress={() => {
                                        if (idx >= defaultTemplates.length) {
                                            const updated = [
                                                ...customTemplates,
                                            ];
                                            updated.splice(
                                                idx - defaultTemplates.length,
                                                1
                                            );
                                            setCustomTemplates(updated);
                                        }
                                    }}
                                    onPress={() =>
                                        setMessageMap((prev) => ({
                                            ...prev,
                                            [item.id]: tpl,
                                        }))
                                    }
                                    style={styles.templateButton}
                                >
                                    <Text style={styles.templateText}>
                                        📄{" "}
                                        {tpl.length > 35
                                            ? tpl.slice(0, 35) + "…"
                                            : tpl}
                                    </Text>
                                </TouchableOpacity>
                            ))}
                        </View>

                        <TextInput
                            style={styles.messageInput}
                            placeholder="✏️ Message à envoyer par SMS"
                            value={raw}
                            onChangeText={(text) =>
                                setMessageMap((prev) => ({
                                    ...prev,
                                    [item.id]: text,
                                }))
                            }
                        />
                    </View>

                    <View style={styles.actionsColumn}>
                        <TouchableOpacity
                            style={[styles.actionButton, styles.actionButtonCall]}
                            onPress={() => {
                                notifyClient(item, "téléphone");
                                Linking.openURL(`tel:${item.phone}`);
                            }}
                        >
                            <Text style={[styles.actionText, styles.actionTextCall]}>
                                📞 Appeler
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.actionButton, styles.actionButtonSms]}
                            onPress={() => {
                                notifyClient(item, "sms");
                                const encoded = encodeURIComponent(message);
                                Linking.openURL(
                                    `sms:${item.phone}?body=${encoded}`
                                );
                            }}
                        >
                            <Text style={[styles.actionText, styles.actionTextSms]}>
                                📩 Envoyer
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.actionButton, styles.actionButtonAvis]}
                            onPress={async () => {
                                const avisMessage =
                                    "Bonjour, merci pour votre passage en boutique ! 😊\n" +
                                    "Votre avis nous est précieux. Si vous avez un moment, vous pouvez le partager ici :\n" +
                                    "👉 https://g.page/r/CW8DQ11bfVKeEAE/review\nMerci beaucoup et à bientôt !";

                                const encoded = encodeURIComponent(avisMessage);

                                await supabase
                                    .from("interventions")
                                    .update({
                                        review_requested: true,
                                        notifiedat: new Date().toISOString(),
                                    })
                                    .eq("id", item.intervention_id);

                                const updatedClient = {
                                    ...item,
                                    review_requested: true,
                                    notifiedat: new Date().toISOString(),
                                };

                                setNotifications((prev) =>
                                    prev.map((n) =>
                                        n.id === item.id ? updatedClient : n
                                    )
                                );

                                Linking.openURL(
                                    `sms:${item.phone}?body=${encoded}`
                                );
                            }}
                        >
                            <Text style={[styles.actionText, styles.actionTextAvis]}>
                                ⭐ Avis Google
                            </Text>
                        </TouchableOpacity>

                        {!!item.intervention_id && (
                            <TouchableOpacity
                                style={[styles.actionButton, styles.actionButtonCapture]}
                                onPress={() => pickAndUploadScreenshot(item)}
                                disabled={uploadingScreenshotId === item.id}
                            >
                                {uploadingScreenshotId === item.id ? (
                                    <ActivityIndicator color="#334155" />
                                ) : (
                                    <Text
                                        style={[styles.actionText, styles.actionTextCapture]}
                                    >
                                        📷 Capture SMS
                                    </Text>
                                )}
                            </TouchableOpacity>
                        )}

                        {!item.intervention_id && !!item.order_id && (
                            <TouchableOpacity
                                style={[styles.actionButton, styles.actionButtonCapture]}
                                onPress={() =>
                                    pickAndUploadOrderScreenshot(item)
                                }
                                disabled={uploadingScreenshotId === item.id}
                            >
                                {uploadingScreenshotId === item.id ? (
                                    <ActivityIndicator color="#334155" />
                                ) : (
                                    <Text
                                        style={[styles.actionText, styles.actionTextCapture]}
                                    >
                                        📷 Capture SMS
                                    </Text>
                                )}
                            </TouchableOpacity>
                        )}
                    </View>
                </View>
            </View>
        );
    };

    return (
        <View style={styles.container}>
            <Text style={styles.title}>Notifications Clients</Text>

            {lastNotified.length > 0 && (
                <View style={styles.bannerRow}>
                    {lastNotified.map((c, index) => (
                        <TouchableOpacity
                            key={c.clientId}
                            onPress={() =>
                                navigation.navigate("ClientNotificationsPage", {
                                    clientId: c.clientId,
                                })
                            }
                        >
                            <Text style={styles.bannerText}>
                                {c.notifiedBy === "SMS" ? "📩" : "📞"} {c.name}
                                {index < lastNotified.length - 1 ? "  |  " : ""}
                            </Text>
                        </TouchableOpacity>
                    ))}
                </View>
            )}
            <TextInput
                style={styles.searchInput}
                placeholder="🔍 Rechercher nom ou téléphone"
                value={searchText}
                onChangeText={setSearchText}
            />

            <View style={styles.filterRow}>
                {["all", "sms", "telephone", "relance", "urgence", "avis"].map(
                    (type) => (
                        <TouchableOpacity
                            key={type}
                            style={[
                                styles.filterButton,
                                filterType === type && styles.activeFilter,
                            ]}
                            onPress={() => setFilterType(type)}
                        >
                            <Text
                                style={[
                                    styles.filterText,
                                    filterType === type && styles.filterTextActive,
                                ]}
                            >
                                {type === "all"
                                    ? "Tous"
                                    : type === "sms"
                                    ? "SMS"
                                    : type === "telephone"
                                    ? "Téléphone"
                                    : type === "relance"
                                    ? "📤 Relance"
                                    : type === "avis"
                                    ? "⭐ Avis"
                                    : "⛔ Urgence"}
                            </Text>
                        </TouchableOpacity>
                    )
                )}
            </View>

            {selectedClientId && (
                <TouchableOpacity
                    onPress={() => setSelectedClientId(null)}
                    style={styles.clearButton}
                >
                    <Text style={styles.clearButtonText}>
                        ❌ Réinitialiser le filtre
                    </Text>
                </TouchableOpacity>
            )}

            <View style={styles.addTemplateRow}>
                <TextInput
                    placeholder="Ajouter un modèle de message..."
                    value={newTemplate}
                    onChangeText={setNewTemplate}
                    style={styles.newTemplateInput}
                />
                <TouchableOpacity
                    style={styles.addButton}
                    onPress={() => {
                        if (newTemplate.trim()) {
                            setCustomTemplates([
                                ...customTemplates,
                                newTemplate.trim(),
                            ]);
                            setNewTemplate("");
                        }
                    }}
                >
                    <Text style={styles.addButtonText}>+ Ajouter</Text>
                </TouchableOpacity>
            </View>

            <FlatList
                data={filtered}
                keyExtractor={(item) => item.id}
                renderItem={renderItem}
                contentContainerStyle={{ paddingBottom: 20 }}
            />

            <View style={styles.paginationRow}>
                <TouchableOpacity
                    style={[
                        styles.pageButton,
                        currentPage === 1 && styles.pageButtonDisabled,
                    ]}
                    disabled={currentPage === 1}
                    onPress={() => {
                        if (currentPage > 1) setCurrentPage(currentPage - 1);
                    }}
                >
                    <Image
                        source={require("../assets/icons/chevrong.png")}
                        style={[
                            styles.pageButtonIcon,
                            { tintColor: currentPage === 1 ? "#cbd5e1" : "#4338ca" },
                        ]}
                    />
                </TouchableOpacity>
                <Text style={styles.pageIndicator}>
                    Page {currentPage} /{" "}
                    {Math.max(
                        1,
                        Math.ceil(filteredItems.length / itemsPerPage)
                    )}
                </Text>
                <TouchableOpacity
                    style={[
                        styles.pageButton,
                        currentPage >=
                            Math.max(1, Math.ceil(filteredItems.length / itemsPerPage)) &&
                            styles.pageButtonDisabled,
                    ]}
                    disabled={
                        currentPage >=
                        Math.max(1, Math.ceil(filteredItems.length / itemsPerPage))
                    }
                    onPress={() => {
                        const totalPages = Math.max(
                            1,
                            Math.ceil(filteredItems.length / itemsPerPage)
                        );
                        if (currentPage < totalPages) setCurrentPage(currentPage + 1);
                    }}
                >
                    <Image
                        source={require("../assets/icons/chevrond.png")}
                        style={[
                            styles.pageButtonIcon,
                            {
                                tintColor:
                                    currentPage >=
                                    Math.max(1, Math.ceil(filteredItems.length / itemsPerPage))
                                        ? "#cbd5e1"
                                        : "#4338ca",
                            },
                        ]}
                    />
                </TouchableOpacity>
            </View>

            <BackButton onPress={() => navigation.goBack()} style={{ marginTop: 12 }} />

            <AlertBox
                visible={urgentCount > 0}
                title="⛔️ Urgences détectées"
                message={`${urgentCount} client(s) ont été notifiés depuis plus de 30 jours sans récupération.`}
                cancelText="OK"
                confirmText="Voir"
                onClose={() => setUrgentCount(0)}
                onConfirm={() => {
                    setUrgentCount(0);
                    setFilterType("urgence");
                }}
            />

            <AlertBox
                visible={!!reviewConfirmItem}
                title="Avis reçu et répondu ?"
                message="Confirme que tu as bien reçu un avis et que tu y as répondu."
                cancelText="Annuler"
                confirmText="Oui, confirmé"
                onClose={() => setReviewConfirmItem(null)}
                onConfirm={async () => {
                    const item = reviewConfirmItem;
                    setReviewConfirmItem(null);
                    await supabase
                        .from("interventions")
                        .update({ review_responded: true })
                        .eq("id", item.intervention_id);

                    const updatedClient = {
                        ...item,
                        review_responded: true,
                    };
                    setNotifications((prev) =>
                        prev.map((n) => (n.id === item.id ? updatedClient : n))
                    );
                }}
            />

            <CustomAlert
                visible={alertVisible}
                title={alertTitle}
                message={alertMessage}
                onClose={() => setAlertVisible(false)}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        padding: 16,
        paddingTop: 16 + (StatusBar.currentHeight || 0),
        backgroundColor: "#eef2ff",
    },
    title: {
        fontSize: 22,
        fontWeight: "800",
        marginBottom: 12,
        textAlign: "center",
        color: "#0f172a",
    },
    searchInput: {
        backgroundColor: "#ffffff",
        borderWidth: 1.5,
        borderColor: "#c7d2fe",
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 12,
        marginBottom: 10,
        fontSize: 16,
        color: "#0f172a",
    },
    filterRow: {
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "center",
        marginBottom: 10,
        gap: 10,
    },
    filterButton: {
        paddingVertical: 8,
        paddingHorizontal: 16,
        backgroundColor: "#ffffff",
        borderWidth: 1.5,
        borderColor: "#c7d2fe",
        borderRadius: 20,
    },
    activeFilter: { backgroundColor: "#4f46e5", borderColor: "#4f46e5" },
    filterText: { color: "#3730a3", fontWeight: "bold" },
    filterTextActive: { color: "#ffffff" },
    addTemplateRow: { flexDirection: "row", gap: 10, marginBottom: 12 },
    newTemplateInput: {
        flex: 1,
        backgroundColor: "#ffffff",
        borderWidth: 1.5,
        borderColor: "#c7d2fe",
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 12,
        fontSize: 14,
        color: "#0f172a",
    },
    addButton: {
        backgroundColor: "#d1fae5",
        borderWidth: 1.5,
        borderColor: "#6ee7b7",
        paddingHorizontal: 14,
        justifyContent: "center",
        borderRadius: 12,
    },
    addButtonText: { color: "#065f46", fontWeight: "bold" },
    card: {
        backgroundColor: "#ffffff",
        padding: 16,
        marginBottom: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: "#e0e7ff",
        elevation: 2,
        shadowColor: "#312e81",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.08,
        shadowRadius: 6,
    },
    name: { fontSize: 18, fontWeight: "bold", color: "#0f172a" },
    phone: { fontSize: 16, color: "#475569" },
    methodRow: { flexDirection: "row", gap: 10, marginTop: 8 },
    badge: {
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 20,
        fontWeight: "bold",
        fontSize: 13,
    },
    headerRow: { flexDirection: "row", alignItems: "center" },
    actionsColumn: {
        flexDirection: "column",
        alignItems: "flex-end",
        gap: 6,
        marginLeft: 10,
    },
    actionText: { fontWeight: "bold", fontSize: 16 },
    paginationRow: {
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "center",
        gap: 16,
        marginTop: 10,
        paddingHorizontal: 10,
    },
    pageButton: {
        width: 38,
        height: 38,
        borderRadius: 19,
        justifyContent: "center",
        alignItems: "center",
        backgroundColor: "#eef2ff",
        borderWidth: 1,
        borderColor: "#c7d2fe",
    },
    pageButtonDisabled: {
        backgroundColor: "#f3f4f6",
        borderColor: "#e5e7eb",
    },
    pageButtonIcon: { width: 18, height: 18 },
    pageIndicator: { fontSize: 14, fontWeight: "700", color: "#333" },
    messageInput: {
        backgroundColor: "#ffffff",
        borderWidth: 1.5,
        borderColor: "#c7d2fe",
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 10,
        marginTop: 10,
        fontSize: 14,
        color: "#0f172a",
    },
    templateRow: {
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 6,
        marginTop: 8,
    },
    templateButton: {
        backgroundColor: "#e0e7ff",
        borderWidth: 1,
        borderColor: "#c7d2fe",
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 20,
    },
    templateText: { fontSize: 12, color: "#3730a3" },
    banner: {
        backgroundColor: "#eef2ff",
        borderWidth: 1,
        borderColor: "#e0e7ff",
        padding: 10,
        borderRadius: 10,
        marginBottom: 10,
    },
    bannerTitle: {
        fontWeight: "bold",
        marginBottom: 4,
        color: "#3730a3",
    },
    bannerRow: {
        flexDirection: "row",
        justifyContent: "center",
        flexWrap: "wrap",
        marginTop: 2,
        marginBottom: 10,
        gap: 6,
    },
    bannerText: {
        color: "#3730a3",
        fontSize: 13,
        textAlign: "center",
        textDecorationLine: "underline",
    },
    clearButton: {
        alignSelf: "center",
        marginTop: 6,
        marginBottom: 10,
        backgroundColor: "#fef3c7",
        borderWidth: 1.5,
        borderColor: "#fcd34d",
        paddingHorizontal: 16,
        paddingVertical: 6,
        borderRadius: 20,
    },
    clearButtonText: {
        color: "#92400e",
        fontWeight: "bold",
        fontSize: 14,
    },
    urgentBadge: {
        backgroundColor: "#fee2e2",
        color: "#b91c1c",
        borderWidth: 1,
        borderColor: "#fecaca",
        alignSelf: "flex-start",
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 10,
        fontWeight: "bold",
        marginTop: 6,
        fontSize: 13,
    },
    actionButton: {
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: 20,
        borderWidth: 1,
        marginBottom: 6,
    },
    actionButtonCall: { backgroundColor: "#d1fae5", borderColor: "#6ee7b7" },
    actionTextCall: { color: "#065f46" },
    actionButtonSms: { backgroundColor: "#e0e7ff", borderColor: "#c7d2fe" },
    actionTextSms: { color: "#3730a3" },
    actionButtonAvis: { backgroundColor: "#fef3c7", borderColor: "#fcd34d" },
    actionTextAvis: { color: "#92400e" },
    actionButtonCapture: { backgroundColor: "#e2e8f0", borderColor: "#cbd5e1" },
    actionTextCapture: { color: "#334155" },
});
