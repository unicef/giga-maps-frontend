import en from './en.json'
import es from './es.json'
import pt from './pt.json'
import fr from './fr.json'
import enCountry from './en-country.json'
import esCountry from './es-country.json'
import ptCountry from './pt-country.json'
import frCountry from './fr-country.json'

export default {
  en: {
    ...en,
    ...enCountry
  }, es: {
    ...es,
    ...esCountry
  }, pt: {
    ...pt,
    ...ptCountry
  }, fr: {
    ...fr,
    ...frCountry
  }
}

