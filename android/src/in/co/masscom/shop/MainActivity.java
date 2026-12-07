package in.co.masscom.shop;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

public final class MainActivity extends Activity {
    private static final Uri SHOP = Uri.parse("https://shop.masscom.co.in/");

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);

        // Open through the browser profile so both launches use the same shop session and browser storage.
        Intent intent = new Intent(Intent.ACTION_VIEW, SHOP);
        Bundle options = new Bundle();
        options.putBinder("android.support.customtabs.extra.SESSION", null);
        options.putBoolean("android.support.customtabs.extra.ENABLE_URLBAR_HIDING", true);
        intent.putExtras(options);
        try {
            startActivity(intent);
            finish();
        } catch (ActivityNotFoundException ex) {
            new AlertDialog.Builder(this)
                .setTitle("Masscom Shop")
                .setMessage("Install or enable a browser to open Masscom Shop.")
                .setPositiveButton(android.R.string.ok, (dialog, which) -> finish())
                .setOnCancelListener(dialog -> finish())
                .show();
        }
    }
}
