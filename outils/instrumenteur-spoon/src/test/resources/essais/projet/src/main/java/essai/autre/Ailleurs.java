package essai.autre;

import org.springframework.stereotype.Service;

/** Un service hors d'un paquet service : la règle ne le regarde pas. */
@Service
public class Ailleurs {

    public String rien() {
        return "rien";
    }
}
