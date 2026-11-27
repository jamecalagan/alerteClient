import React, { useState, useRef, useEffect } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Image,
} from "react-native";
import Signature from "react-native-signature-canvas";
import { supabase } from "../supabaseClient";
import CustomAlert from "../components/CustomAlert";
import AlertBox from "../components/AlertBox";
import { fetchUnpaidOrders, formatEuro } from "../utils/clientDues";
import BackButton from "../components/BackButton";
import { restitutionSummary } from "../utils/repairCheck";
import { RESTITUTION_CLAUSE_SURCHAUFFE } from "../utils/intakeCheck";

export default function SignaturePage({ route, navigation }) {
  const { clientId, interventionId } = route.params || {};

  const [alertVisible, setAlertVisible] = useState(false);
  const [alertTitle, setAlertTitle] = useState("");
  const [alertMessage, setAlertMessage] = useState("");
  const [alertOnClose, setAlertOnClose] = useState(null);

  const showAlert = (title, message, onCloseAction = null) => {
    setAlertTitle(title);
    setAlertMessage(message);
    setAlertOnClose(() => onCloseAction);
    setAlertVisible(true);
  };

  // Signature dessinée sur la tablette (data:image/png;base64,....)
  const [signatureDataUrl, setSignatureDataUrl] = useState(null);

  // Signature déjà en BDD (dépôt), peut être data:image ou URL
  const [existingSignature, setExistingSignature] = useState(null);

  const [guaranteeText, setGuaranteeText] = useState("");
  const [clientInfo, setClientInfo] = useState(null);

  const [receiverName, setReceiverName] = useState("");
  const [description, setDescription] = useState("");
  const [isSigning, setIsSigning] = useState(false);

  const ref = useRef(null);

  // Rappel : commande(s) du client encore à régler au moment de restituer
  // l'intervention (la commande reste sur l'accueil, l'intervention non).
  const [orderDueWarning, setOrderDueWarning] = useState(null);

  const isValidUUID = (id) =>
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/.test(
      id || ""
    );

  useEffect(() => {
    if (!interventionId || !isValidUUID(interventionId)) {
      console.error("Erreur : interventionId invalide ou manquant.");
      return;
    }

    const loadClientAndIntervention = async () => {
      try {
        const { data, error } = await supabase
          .from("interventions")
          .select("*, clients(name, ficheNumber, phone)")
          .eq("id", interventionId)
          .single();

        if (error) throw error;

        setClientInfo(data);

        try {
          const unpaidOrders = await fetchUnpaidOrders(
            data?.client_id || clientId
          );
          if (unpaidOrders.length > 0) {
            const total = unpaidOrders.reduce((sum, o) => sum + o.remaining, 0);
            const detail = unpaidOrders
              .map((o) => `• ${o.product || "Commande"} : ${formatEuro(o.remaining)}`)
              .join("\n");
            setOrderDueWarning({
              clientId: data?.client_id || clientId,
              message: `Ce client a encore ${formatEuro(total)} à régler sur ${
                unpaidOrders.length > 1 ? "ses commandes" : "sa commande"
              } :\n${detail}\n\nPensez à la faire régler en même temps que l'intervention.`,
            });
          }
        } catch (e) {
          console.error("Erreur vérification commandes à régler :", e);
        }

        // Signature de dépôt existante en BDD (colonne dédiée, jamais la colonne
        // "signature" qui sert maintenant à la restitution)
        const sigDb = data?.signatureIntervention || null;

        if (sigDb) {
          setExistingSignature(String(sigDb));
        }

        if (data?.guarantee) setGuaranteeText((prev) => prev || data.guarantee);
        if (data?.receiver_name)
          setReceiverName((prev) => prev || data.receiver_name);

        console.log("🔎 Signature DB:", {
          has_signatureIntervention: !!data?.signatureIntervention,
          signatureIntervention_len: data?.signatureIntervention
            ? String(data.signatureIntervention).length
            : 0,
        });
      } catch (e) {
        console.error("Erreur chargement infos :", e);
      }
    };

    loadClientAndIntervention();
  }, [interventionId]);

  // Quand l’utilisateur valide la signature dans le canvas
  const handleSignature = (sig) => {
    // sig = "data:image/png;base64,...."
    setSignatureDataUrl(sig);
  };

  const handleClearSignature = () => {
    ref.current?.clearSignature();
    setSignatureDataUrl(null);
  };

  const webStyle = `
    .m-signature-pad--footer {display: none; margin: 0px;}
    body,html { width: 100%; height: 100%; margin: 0; padding: 0; }
    .m-signature-pad {
      box-shadow: none; border: 1px solid black; width: 100%; height: 100%; margin: 0 auto;
    }
  `;

  /**
   * 1️⃣ Capturer & confirmer : on enregistre en BDD et on revient
   * On stocke la signature telle quelle (data:image/png;base64,...) dans signature
   * (colonne dédiée à la restitution, distincte de signatureIntervention qui reste le dépôt)
   */
  const handleCaptureAndConfirmSignature = async () => {
    try {
      if (!signatureDataUrl) {
        showAlert("Erreur", "Veuillez fournir une signature.");
        return;
      }

      const { error } = await supabase
        .from("interventions")
        .update({
          status: "Récupéré",
          signature: signatureDataUrl, // ⬅️ signature de restitution, distincte du dépôt
          signature_at: new Date().toISOString(),
          guarantee: guaranteeText,
          receiver_name: receiverName,
          updatedAt: new Date().toISOString(),
        })
        .eq("id", interventionId);

      if (error) throw error;

      showAlert(
        "Succès",
        "La signature et la garantie ont été enregistrées.",
        () => navigation.navigate("RepairedInterventionsListPage")
      );
    } catch (e) {
      console.error("Erreur confirmation signature :", e);
      showAlert(
        "Erreur",
        "Une erreur est survenue lors de l'enregistrement de la signature."
      );
    }
  };

  /**
   * 2️⃣ Capturer & imprimer : on enregistre en BDD puis on va sur PrintPage
   */
  const handleSaveAndNavigateToPrint = async () => {
    try {
      if (!signatureDataUrl) {
        showAlert("Erreur", "Veuillez fournir une signature.");
        return;
      }

      const { error } = await supabase
        .from("interventions")
        .update({
          status: "Récupéré",
          signature: signatureDataUrl, // ⬅️ signature de restitution, distincte du dépôt
          signature_at: new Date().toISOString(),
          guarantee: guaranteeText,
          receiver_name: receiverName,
          updatedAt: new Date().toISOString(),
        })
        .eq("id", interventionId);

      if (error) throw error;

      navigation.navigate("PrintPage", {
        clientInfo: {
          name: clientInfo?.clients?.name || "",
          ficheNumber: clientInfo?.clients?.ficheNumber || "",
          phone: clientInfo?.clients?.phone || "",
        },
        receiverName,
        guaranteeText,
        signature: signatureDataUrl, // on passe la même valeur au print
        description,
        productInfo: {
          deviceType: clientInfo?.deviceType || "",
          brand: clientInfo?.brand || "",
          model: clientInfo?.model || "",
          reference: clientInfo?.reference || "",
          cost: clientInfo?.cost || "",
          remarks: clientInfo?.remarks || "",
          date: clientInfo?.updatedAt || "",
          description: clientInfo?.description || "",
          repairAction: clientInfo?.repair_action || "",
          repairCheck: clientInfo?.repair_check || null,
        },
      });
    } catch (e) {
      console.error("Erreur sauvegarde + impression :", e);
      showAlert(
        "Erreur",
        "Une erreur est survenue lors de la sauvegarde et l'impression."
      );
    }
  };

  /**
   * 2b️⃣ Imprimer sans signature numérique : le client signera la feuille
   * papier à la main. On enregistre quand même la restitution (statut,
   * garantie, réceptionnaire) mais sans toucher au champ signature.
   */
  const handlePrintWithoutSignature = async () => {
    try {
      const { error } = await supabase
        .from("interventions")
        .update({
          status: "Récupéré",
          guarantee: guaranteeText,
          receiver_name: receiverName,
          updatedAt: new Date().toISOString(),
        })
        .eq("id", interventionId);

      if (error) throw error;

      navigation.navigate("PrintPage", {
        clientInfo: {
          name: clientInfo?.clients?.name || "",
          ficheNumber: clientInfo?.clients?.ficheNumber || "",
          phone: clientInfo?.clients?.phone || "",
        },
        receiverName,
        guaranteeText,
        signature: null, // ligne vide à signer à la main sur le papier
        description,
        productInfo: {
          deviceType: clientInfo?.deviceType || "",
          brand: clientInfo?.brand || "",
          model: clientInfo?.model || "",
          reference: clientInfo?.reference || "",
          cost: clientInfo?.cost || "",
          remarks: clientInfo?.remarks || "",
          date: clientInfo?.updatedAt || "",
          description: clientInfo?.description || "",
          repairAction: clientInfo?.repair_action || "",
          repairCheck: clientInfo?.repair_check || null,
        },
      });
    } catch (e) {
      console.error("Erreur impression sans signature :", e);
      showAlert(
        "Erreur",
        "Une erreur est survenue lors de la sauvegarde et l'impression."
      );
    }
  };

  /**
   * 3️⃣ Imprimer en utilisant la signature dépôt déjà existante
   */
  const handlePrintWithExistingSignature = () => {
    if (!existingSignature) {
      showAlert(
        "Aucune signature",
        "Aucune signature dépôt n’a été trouvée sur cette fiche."
      );
      return;
    }

    navigation.navigate("PrintPage", {
      clientInfo: {
        name: clientInfo?.clients?.name || "",
        ficheNumber: clientInfo?.clients?.ficheNumber || "",
        phone: clientInfo?.clients?.phone || "",
      },
      receiverName,
      guaranteeText,
      signature: existingSignature, // URL ou data:image
      description,
      productInfo: {
        deviceType: clientInfo?.deviceType || "",
        brand: clientInfo?.brand || "",
        model: clientInfo?.model || "",
        reference: clientInfo?.reference || "",
        cost: clientInfo?.cost || "",
        remarks: clientInfo?.remarks || "",
        date: clientInfo?.updatedAt || "",
        description: clientInfo?.description || "",
        repairAction: clientInfo?.repair_action || "",
        repairCheck: clientInfo?.repair_check || null,
      },
      useExistingSignature: true,
    });
  };

  return (
    <View style={{ flex: 1 }}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          style={styles.container}
          contentContainerStyle={{ paddingBottom: 30 }}
          keyboardShouldPersistTaps="handled"
          scrollEnabled={!isSigning}
        >
          <Text style={styles.title}>Garantie et restitution</Text>

          {clientInfo?.clients && (
            <View style={styles.infoContainer}>
              <Text style={styles.infoText}>
                Client: {clientInfo.clients.name}
              </Text>
              <Text style={styles.infoText}>
                Fiche N°: {clientInfo.clients.ficheNumber}
              </Text>
              <Text style={styles.infoText}>
                Type d&apos;appareil: {clientInfo.deviceType}{" "}
                {clientInfo.brand} {clientInfo.model}
              </Text>
              <Text style={styles.infoText}>
                Description: {clientInfo.description}
              </Text>
              <Text style={styles.infoText}>
                Coût: {clientInfo.cost} €
              </Text>
            </View>
          )}

          {/* Signature dépôt détectée */}
          {existingSignature && (
            <View style={styles.existingSigBox}>
              <Text style={styles.existingSigTitle}>
                Signature déjà enregistrée (dépôt)
              </Text>
              <Image
                source={{ uri: existingSignature }}
                style={styles.existingSigImage}
                resizeMode="contain"
              />
              <TouchableOpacity
                style={styles.buttonGrey}
                onPress={handlePrintWithExistingSignature}
              >
                <Text style={styles.buttonText}>
                  Imprimer restitution (signature existante)
                </Text>
              </TouchableOpacity>
            </View>
          )}

          <TextInput
            style={styles.input}
            placeholder="Remarques / garantie"
            value={guaranteeText}
            onChangeText={setGuaranteeText}
          />
          <TextInput
            style={styles.input}
            placeholder="Nom de la personne récupérant le matériel"
            value={receiverName}
            onChangeText={setReceiverName}
          />

          <Text style={styles.fixedText}>
            Je soussigné(e), M./Mme{" "}
            {receiverName || clientInfo?.clients?.name || "____________________"}
            , atteste avoir récupéré le matériel mentionné et reconnais avoir été
            informé(e) des conditions suivantes :
            {"\n\n"}
            <Text style={styles.boldText}>
              1. Garantie commerciale – durée et portée :
            </Text>
            {"\n"}Le matériel restitué est couvert par une garantie commerciale
            de trois (3) mois à compter de la date de restitution. Cette
            garantie ne s’applique qu’à la panne initialement identifiée et
            réparée. Toute autre anomalie ultérieure est exclue. Les réparations
            liées à une oxydation / liquide ne sont pas couvertes.
            {"\n\n"}
            <Text style={styles.boldText}>2. Délais de réclamation :</Text>
            {"\n"}Le client dispose de dix (10) jours calendaires pour toute
            réclamation.
            {"\n\n"}
            <Text style={styles.boldText}>3. Exclusions de garantie :</Text>
            {"\n"}La garantie devient caduque en cas de mauvaise utilisation,
            choc, liquide, ou intervention tierce.
            {"\n\n"}
            <Text style={styles.boldText}>4. Responsabilité données :</Text>
            {"\n"}Le client reste responsable de ses sauvegardes.
            {"\n\n"}
            <Text style={styles.boldText}>5. Appareil restitué et testé devant moi :</Text>
            {"\n"}Le matériel a été testé devant moi et présenté comme fonctionnel au moment
            de la remise, pour la panne réparée.
            {(() => {
              // Test après réparation (fiche de prise en charge) : rappelé avant la signature
              const resume = restitutionSummary(clientInfo?.repair_check);
              if (!resume) return null;
              return (
                <Text>
                  {resume.ok.length ? `\nFonctions vérifiées : ${resume.ok.join(", ")}.` : ""}
                  {resume.defauts.length ? (
                    <Text style={styles.boldText}>
                      {`\nAutres défauts constatés : ${resume.defauts.join(", ")} (${resume.devis}).`}
                    </Text>
                  ) : null}
                </Text>
              );
            })()}
            {"\n\n"}Fait à : Drancy
            {"\n"}Le : {new Date().toLocaleDateString("fr-FR")}
          </Text>

          {/* Clause surchauffe, toutes interventions (27/11/2026) */}
          <Text style={styles.clauseBox}>
            <Text style={styles.boldText}>Après une surchauffe : </Text>
            {RESTITUTION_CLAUSE_SURCHAUFFE}
          </Text>

          <Text style={styles.fixedText}>Signature du client :</Text>

          <View style={{ height: 300, marginTop: 10, marginBottom: 10 }}>
            <Signature
              ref={ref}
              onOK={handleSignature}
              onBegin={() => setIsSigning(true)}
              onEnd={() => {
                ref.current?.readSignature();
                setIsSigning(false);
              }}
              descriptionText="Signature"
              confirmText="Confirmer"
              webStyle={webStyle}
            />
          </View>

          <BackButton onPress={() => navigation.goBack()} style={{ marginTop: 10 }} />

          <View style={styles.buttonsContainer}>
            <TouchableOpacity
              style={styles.button}
              onPress={handleCaptureAndConfirmSignature}
            >
              <Text style={styles.buttonText}>Capturer et Confirmer</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.buttonGreen}
              onPress={handleSaveAndNavigateToPrint}
            >
              <Text style={styles.buttonText}>Capturer et Imprimer</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.button, styles.clearButton]}
              onPress={handleClearSignature}
            >
              <Text style={styles.buttonText}>Effacer la signature</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.buttonGrey}
            onPress={handlePrintWithoutSignature}
          >
            <Text style={styles.buttonText}>
              Imprimer sans signature (signature papier à la main)
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>

      <AlertBox
        visible={!!orderDueWarning}
        title="Attention : commande à régler"
        message={orderDueWarning?.message || ""}
        cancelText="Voir la commande"
        confirmText="Continuer la restitution"
        onClose={() => {
          const warning = orderDueWarning;
          setOrderDueWarning(null);
          if (warning?.clientId) {
            navigation.navigate("OrdersPage", {
              clientId: warning.clientId,
              clientName: clientInfo?.clients?.name || "",
              clientPhone: clientInfo?.clients?.phone || "",
              clientNumber: clientInfo?.clients?.ficheNumber || "",
            });
          }
        }}
        onConfirm={() => setOrderDueWarning(null)}
      />

      <CustomAlert
        visible={alertVisible}
        title={alertTitle}
        message={alertMessage}
        onClose={() => {
          setAlertVisible(false);
          if (alertOnClose) alertOnClose();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20, backgroundColor: "#f2f2f2" },
  fixedText: { fontSize: 16, lineHeight: 18, color: "#000" },
  title: {
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 20,
    textAlign: "center",
  },
  infoContainer: { marginBottom: 10 },
  infoText: { fontSize: 16, color: "#333", marginBottom: 5 },
  input: {
    borderWidth: 1,
    borderColor: "#ccc",
    padding: 10,
    marginBottom: 10,
    borderRadius: 5,
    backgroundColor: "#fff",
  },
  buttonsContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 5,
  },
  button: {
    backgroundColor: "#007BFF",
    padding: 15,
    borderRadius: 2,
    alignItems: "center",
    flex: 1,
    marginHorizontal: 5,
    marginVertical: 20,
  },
  buttonGreen: {
    backgroundColor: "#028d0e",
    padding: 15,
    borderRadius: 2,
    alignItems: "center",
    flex: 1,
    marginHorizontal: 5,
    marginVertical: 20,
  },
  clearButton: { backgroundColor: "#FF6347" },
  buttonGrey: {
    backgroundColor: "#555",
    padding: 12,
    borderRadius: 2,
    alignItems: "center",
    marginTop: 10,
  },
  buttonText: { color: "#fff", fontWeight: "bold", textAlign: "center" },
  boldText: { fontSize: 16, color: "#000000", fontWeight: "bold" },
  clauseBox: {
    marginTop: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: "#000",
    backgroundColor: "#fff",
    padding: 10,
    fontSize: 16,
    lineHeight: 20,
    color: "#000",
  },

  existingSigBox: {
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#ccc",
    padding: 10,
    borderRadius: 5,
    marginBottom: 10,
  },
  existingSigTitle: {
    fontSize: 15,
    fontWeight: "bold",
    marginBottom: 8,
    color: "#000",
    textAlign: "center",
  },
  existingSigImage: {
    width: "100%",
    height: 120,
    borderWidth: 1,
    borderColor: "#000",
    backgroundColor: "#fafafa",
  },
});
