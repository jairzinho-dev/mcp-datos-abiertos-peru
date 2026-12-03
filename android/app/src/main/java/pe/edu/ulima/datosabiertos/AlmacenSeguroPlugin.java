package pe.edu.ulima.datosabiertos;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Guarda textos pequeños (las API keys del usuario) cifrados con AES-256-GCM. La clave AES se crea
 * dentro de Android Keystore: no se puede leer ni exportar, ni siquiera con acceso a los archivos de
 * la app; el texto cifrado queda en SharedPreferences privadas.
 *
 * Desde JavaScript: AlmacenSeguro.guardar({clave, valor}), AlmacenSeguro.leer({clave}) → {valor|null},
 * AlmacenSeguro.borrar({clave}).
 */
@CapacitorPlugin(name = "AlmacenSeguro")
public class AlmacenSeguroPlugin extends Plugin {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "datos-abiertos-claves-api";
    private static final String PREFERENCIAS = "almacen_seguro";
    private static final String CIFRADO = "AES/GCM/NoPadding";

    private SharedPreferences preferencias() {
        return getContext().getSharedPreferences(PREFERENCIAS, Context.MODE_PRIVATE);
    }

    private SecretKey claveMaestra() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return ((KeyStore.SecretKeyEntry) ks.getEntry(ALIAS, null)).getSecretKey();
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return gen.generateKey();
    }

    private static String clave(PluginCall call) {
        String c = call.getString("clave");
        return c == null || c.isEmpty() ? null : c;
    }

    @PluginMethod
    public void guardar(PluginCall call) {
        String clave = clave(call);
        String valor = call.getString("valor");
        if (clave == null || valor == null) {
            call.reject("Faltan «clave» o «valor»");
            return;
        }
        try {
            Cipher c = Cipher.getInstance(CIFRADO);
            c.init(Cipher.ENCRYPT_MODE, claveMaestra());
            byte[] cifrado = c.doFinal(valor.getBytes(StandardCharsets.UTF_8));
            String guardado = Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(cifrado, Base64.NO_WRAP);
            preferencias().edit().putString(clave, guardado).apply();
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo cifrar el dato: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void leer(PluginCall call) {
        String clave = clave(call);
        if (clave == null) {
            call.reject("Falta «clave»");
            return;
        }
        JSObject r = new JSObject();
        String guardado = preferencias().getString(clave, null);
        if (guardado == null) {
            r.put("valor", null);
            call.resolve(r);
            return;
        }
        try {
            String[] partes = guardado.split(":", 2);
            Cipher c = Cipher.getInstance(CIFRADO);
            c.init(Cipher.DECRYPT_MODE, claveMaestra(), new GCMParameterSpec(128, Base64.decode(partes[0], Base64.NO_WRAP)));
            r.put("valor", new String(c.doFinal(Base64.decode(partes[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
        } catch (Exception e) {
            // La clave del Keystore cambió (p. ej. datos restaurados en otro equipo): el dato ya no se
            // puede descifrar. Se borra y la app vuelve a pedir la API key.
            preferencias().edit().remove(clave).apply();
            r.put("valor", null);
        }
        call.resolve(r);
    }

    @PluginMethod
    public void borrar(PluginCall call) {
        String clave = clave(call);
        if (clave != null) preferencias().edit().remove(clave).apply();
        call.resolve();
    }
}
